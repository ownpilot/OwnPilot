/**
 * The tools of a turn have to be stored with its answer: after a restart the
 * conversation is rebuilt from the database, and what a tool returned is only
 * in the trace. This runs the real agent behind the real stages.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const { addMessage, logChatEvent } = vi.hoisted(() => ({
  addMessage: vi.fn(),
  logChatEvent: vi.fn(),
}));

vi.mock('../../assistant/index.js', () => ({
  checkToolCallApproval: async () => ({ approved: true }),
}));
vi.mock('../../db/repositories/index.js', () => ({
  ChatRepository: class {
    getOrCreateConversation = async () => ({ id: 'c1', title: 't', messageCount: 0 });
    getLatestMessage = async () => null;
    addMessage = addMessage;
  },
  LogsRepository: class {
    log = async () => undefined;
  },
}));
vi.mock('../../ws/server.js', () => ({ wsGateway: { broadcast: vi.fn() } }));
vi.mock('../usage-tracking.js', () => ({ usageTracker: { record: vi.fn() } }));
vi.mock('../../audit/index.js', () => ({ logChatEvent }));

import { Agent, ConversationMemory } from '@ownpilot/core/agent';
import { ToolRegistry } from '@ownpilot/core/tools';
import type {
  MessageProcessingResult,
  NormalizedMessage,
  PipelineContext,
  StreamCallbacks,
} from '@ownpilot/core/services';
import { restoreHistory } from '../agent/restore-history.js';
import { createAgentExecutionMiddleware } from './agent-execution.js';
import { createAuditMiddleware } from './audit.js';
import { createPersistenceMiddleware } from './persistence.js';

const call = (id: string, name: string, args: object) => ({
  id,
  type: 'function',
  function: { name, arguments: JSON.stringify(args) },
});

/** Two tools in one step, one of them through the dispatcher, then an answer. */
const STEPS = [
  { tool_calls: [call('t1', 'weather', { city: 'Izmir' }), call('t2', 'broken', {})] },
  { tool_calls: [call('t3', 'use_tool', { tool_name: 'weather', arguments: { city: 'Van' } })] },
  { content: 'It is sunny.' },
];

async function runTurn(stream?: StreamCallbacks, lastStepFails = false) {
  let step = 0;
  vi.stubGlobal('fetch', async () => {
    const message = STEPS[step++]!;
    if (lastStepFails && step === STEPS.length) return new Response('no', { status: 400 });
    return new Response(JSON.stringify({ id: 'r', choices: [{ message }] }));
  });

  const tools = new ToolRegistry();
  const parameters = { type: 'object' as const, properties: {} };
  tools.register({ name: 'weather', description: 'w', parameters }, async (args) => ({
    content: `sunny in ${String(args.city)}`,
  }));
  tools.register({ name: 'use_tool', description: 'u', parameters }, async (args) => ({
    content: `sunny in ${String((args.arguments as { city: string }).city)}`,
  }));
  tools.register({ name: 'broken', description: 'b', parameters }, async () => {
    throw new Error('no wind');
  });
  const agent = new Agent(
    {
      name: 'a',
      systemPrompt: 's',
      provider: { provider: 'openai', apiKey: 'k' },
      model: { model: 'm', maxTokens: 100 },
      maxTurns: 10,
      maxToolCalls: 100,
    } as ConstructorParameters<typeof Agent>[0],
    { tools }
  );

  const store = new Map<string, unknown>(
    Object.entries({ agent, conversationId: 'c1', provider: 'openai', model: 'm', stream })
  );
  const ctx = {
    get: (key: string) => store.get(key),
    set: (key: string, value: unknown) => void store.set(key, value),
    has: (key: string) => store.has(key),
    addStage: () => undefined,
    addWarning: () => undefined,
    aborted: false,
  } as PipelineContext;
  const message: NormalizedMessage = {
    id: 'm1',
    sessionId: 'c1',
    role: 'user',
    content: 'How is the weather?',
    metadata: { source: 'channel' },
    timestamp: new Date(),
  };
  const stages = [
    createAuditMiddleware(),
    createPersistenceMiddleware(),
    createAgentExecutionMiddleware(),
  ];
  const run = (i: number): Promise<MessageProcessingResult> =>
    stages[i]!(message, ctx, () => run(i + 1));
  return run(0);
}

const storedAnswer = () =>
  addMessage.mock.calls.map(([m]) => m).find((m) => m.role === 'assistant')!;

beforeEach(() => vi.clearAllMocks());
afterEach(() => vi.unstubAllGlobals());

describe('the tools of a turn', () => {
  it('are stored with the answer and come back after a restart', async () => {
    const result = await runTurn();
    expect(result.response.content).toBe('It is sunny.');

    const { trace } = storedAnswer();
    // Tools of one step run side by side, and are listed as they end.
    const toolCalls = [...trace.toolCalls].sort((a, b) => a.id.localeCompare(b.id));
    expect(toolCalls).toEqual([
      expect.objectContaining({
        id: 't1',
        name: 'weather',
        arguments: { city: 'Izmir' },
        result: 'sunny in Izmir',
        success: true,
        duration: expect.any(Number),
      }),
      expect.objectContaining({ id: 't2', name: 'broken', success: false }),
      // The tool that ran, not the dispatcher.
      expect.objectContaining({ id: 't3', name: 'weather', arguments: { city: 'Van' } }),
    ]);

    const memory = new ConversationMemory();
    const { id } = memory.create('s');
    restoreHistory(memory, id, [
      { role: 'user', content: 'How is the weather?' },
      { role: 'assistant', content: 'It is sunny.', trace },
    ]);
    expect(JSON.stringify(memory.get(id)!.messages[0])).toContain('sunny in Izmir');
  });

  it('has everything the pages read from a trace', async () => {
    const result = await runTurn();
    const { trace } = storedAnswer();
    expect(trace).toEqual({
      duration: expect.any(Number),
      toolCalls: expect.any(Array),
      modelCalls: expect.any(Array),
      autonomyChecks: [],
      dbOperations: { reads: 0, writes: 0 },
      memoryOps: { adds: 0, recalls: 0 },
      triggersFired: [],
      errors: [],
      mcpToolEvents: [],
      events: trace.toolCalls.map((tool: { name: string; success: boolean; duration: number }) => ({
        type: 'tool_call',
        name: tool.name,
        success: tool.success,
        duration: tool.duration,
      })),
      request: expect.objectContaining({ provider: 'openai', model: 'm' }),
      response: expect.objectContaining({ status: 'success' }),
    });
    // The route that answers without streaming reads it from the response.
    expect(result.response.metadata.trace).toEqual(trace);
  });

  it('are collected and still reported when a channel shows progress', async () => {
    const onToolStart = vi.fn();
    const onToolEnd = vi.fn();
    await runTurn({ onToolStart, onToolEnd });

    expect(storedAnswer().trace.toolCalls).toHaveLength(3);
    expect(onToolStart).toHaveBeenCalledTimes(3);
    expect(onToolEnd).toHaveBeenCalledWith(
      expect.objectContaining({ id: 't1' }),
      expect.objectContaining({ content: 'sunny in Izmir', isError: false })
    );
  });

  it('are counted in the audit log, also when the turn fails later', async () => {
    await runTurn();
    expect(logChatEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'complete', toolCallCount: 3 })
    );
    await runTurn(undefined, true);
    expect(logChatEvent).toHaveBeenLastCalledWith(
      expect.objectContaining({ type: 'error', toolCallCount: 3 })
    );
  });
});
