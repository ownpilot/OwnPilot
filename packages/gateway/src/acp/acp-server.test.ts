/**
 * Tests for the ACP server adapter (AcpServerAgent).
 *
 * Mocks the SDK + gateway dependencies so we can drive the public Agent
 * methods directly and assert:
 *   - initialize advertises our capabilities
 *   - newSession resolves defaults, creates a chat agent, returns an ID
 *   - prompt flattens ACP content blocks, dispatches to agent.chat(),
 *     pipes streamed chunks + tool calls into sessionUpdate
 *   - cancel aborts the in-flight prompt
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AgentContext } from '@agentclientprotocol/sdk';

const mockChat = vi.fn();
const mockCancel = vi.fn();
const mockGetOrCreate = vi.fn();
const mockResolveDefaults = vi.fn();

vi.mock('../services/agent/service.js', () => ({
  getOrCreateChatAgent: (...args: unknown[]) => mockGetOrCreate(...args),
}));

const mockApproval = vi.fn();
vi.mock('../assistant/index.js', () => ({
  checkToolCallApproval: (...args: unknown[]) => mockApproval(...args),
}));

vi.mock('../services/app-settings.js', () => ({
  resolveDefaultProviderAndModel: (...args: unknown[]) => mockResolveDefaults(...args),
}));

vi.mock('../services/log.js', () => ({
  getLog: () => ({
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
  }),
}));

// Real SDK exports remain available; only the types we use at runtime
// matter. PROTOCOL_VERSION is read by initialize().
import {
  AcpServerAgent,
  runAcpServer,
  flattenContentBlocks,
  parseToolArguments,
} from './acp-server.js';
import {
  PROTOCOL_VERSION,
  client as createClient,
  type AnyMessage,
} from '@agentclientprotocol/sdk';

function makeConnection(): { conn: Pick<AgentContext, 'notify'>; updates: unknown[] } {
  const updates: unknown[] = [];
  const conn = {
    notify: vi.fn(async (_method: string, u: unknown) => {
      updates.push(u);
    }),
  } as Pick<AgentContext, 'notify'>;
  return { conn, updates };
}

it('exchanges initialize, session and streamed prompt messages through the real ACP SDK', async () => {
  const toServer = new TransformStream<AnyMessage>();
  const toClient = new TransformStream<AnyMessage>();
  const server = runAcpServer({ readable: toServer.readable, writable: toClient.writable });
  const updates: unknown[] = [];
  const peer = createClient()
    .onNotification('session/update', ({ params }) => {
      updates.push(params);
    })
    .connect({ readable: toClient.readable, writable: toServer.writable });
  mockResolveDefaults.mockResolvedValue({ provider: 'openai', model: 'test-model' });
  mockChat.mockImplementation(
    async (
      _message: string,
      options: { onChunk: (chunk: { content: string; done: boolean }) => void }
    ) => {
      options.onChunk({ content: 'Transport verified', done: false });
      return { ok: true, value: { content: 'Transport verified' } };
    }
  );
  try {
    expect(
      await peer.agent.request('initialize', {
        protocolVersion: PROTOCOL_VERSION,
        clientCapabilities: {},
      })
    ).toMatchObject({ protocolVersion: PROTOCOL_VERSION });
    const session = await peer.agent.request('session/new', { cwd: '/review', mcpServers: [] });
    expect(
      await peer.agent.request('session/prompt', {
        sessionId: session.sessionId,
        prompt: [{ type: 'text', text: 'Verify the transport' }],
      })
    ).toEqual({ stopReason: 'end_turn' });
    await expect
      .poll(() => updates, { timeout: 1000 })
      .toContainEqual({
        sessionId: session.sessionId,
        update: {
          sessionUpdate: 'agent_message_chunk',
          content: { type: 'text', text: 'Transport verified' },
        },
      });
    expect(mockChat).toHaveBeenCalledWith(
      'Verify the transport',
      expect.objectContaining({ stream: true })
    );
  } finally {
    await peer.close();
    await server.close();
  }
});

beforeEach(() => {
  mockChat.mockReset();
  mockCancel.mockReset();
  mockGetOrCreate.mockReset();
  mockResolveDefaults.mockReset();
  mockApproval.mockReset();
  mockApproval.mockResolvedValue({ approved: true, requiresApproval: false });
  mockGetOrCreate.mockResolvedValue({ chat: mockChat, cancel: mockCancel });
});

describe('flattenContentBlocks', () => {
  it('joins text blocks with double newlines', () => {
    expect(
      flattenContentBlocks([
        { type: 'text', text: 'first' },
        { type: 'text', text: 'second' },
      ])
    ).toBe('first\n\nsecond');
  });

  it('includes resource_link as a placeholder line', () => {
    expect(
      flattenContentBlocks([
        { type: 'text', text: 'check this' },
        { type: 'resource_link', uri: 'file:///foo.txt', name: 'foo.txt' },
      ])
    ).toBe('check this\n\n[resource: file:///foo.txt]');
  });

  it('prefers embedded resource text when present', () => {
    expect(
      flattenContentBlocks([
        {
          type: 'resource',
          resource: { uri: 'file:///bar.txt', text: 'inline body', mimeType: 'text/plain' },
        },
      ])
    ).toBe('inline body');
  });
});

describe('parseToolArguments', () => {
  it('parses a JSON object', () => {
    expect(parseToolArguments('{"path":"/foo"}')).toEqual({ path: '/foo' });
  });

  it('wraps a scalar JSON value in { value }', () => {
    expect(parseToolArguments('42')).toEqual({ value: 42 });
  });

  it('wraps non-JSON in { raw }', () => {
    expect(parseToolArguments('not json')).toEqual({ raw: 'not json' });
  });

  it('returns empty object for empty input', () => {
    expect(parseToolArguments('')).toEqual({});
  });
});

describe('AcpServerAgent.initialize', () => {
  it('advertises our protocol version and capabilities', async () => {
    const { conn } = makeConnection();
    const agent = new AcpServerAgent(conn);

    const result = await agent.initialize({ protocolVersion: PROTOCOL_VERSION });
    expect(result.protocolVersion).toBe(PROTOCOL_VERSION);
    expect(result.agentCapabilities?.loadSession).toBe(false);
    expect(result.authMethods).toEqual([]);
  });
});

describe('AcpServerAgent.newSession', () => {
  it('throws when no default provider is configured', async () => {
    const { conn } = makeConnection();
    const agent = new AcpServerAgent(conn);
    mockResolveDefaults.mockResolvedValue({ provider: null, model: null });

    await expect(agent.newSession({ cwd: '/tmp', mcpServers: [] })).rejects.toThrow(
      /No default LLM provider/
    );
  });

  it('creates a chat agent and returns a unique session id', async () => {
    const { conn } = makeConnection();
    const agent = new AcpServerAgent(conn);
    mockResolveDefaults.mockResolvedValue({ provider: 'openai', model: 'gpt-4o' });

    const r1 = await agent.newSession({ cwd: '/repo', mcpServers: [] });
    const r2 = await agent.newSession({ cwd: '/repo', mcpServers: [] });

    expect(r1.sessionId).toMatch(/^[0-9a-f-]{36}$/);
    expect(r2.sessionId).not.toBe(r1.sessionId);
    // Each session gets its own chat agent: the session id is the cache key's
    // conversation id, so two sessions on the same cwd never share one agent
    // (shared history + shared isProcessing lock).
    expect(mockGetOrCreate).toHaveBeenNthCalledWith(
      1,
      'openai',
      'gpt-4o',
      undefined,
      { path: '/repo' },
      r1.sessionId
    );
    expect(mockGetOrCreate).toHaveBeenNthCalledWith(
      2,
      'openai',
      'gpt-4o',
      undefined,
      { path: '/repo' },
      r2.sessionId
    );
  });
});

describe('AcpServerAgent.prompt', () => {
  it('throws on unknown session id', async () => {
    const { conn } = makeConnection();
    const agent = new AcpServerAgent(conn);
    await expect(
      agent.prompt({ sessionId: 'nope', prompt: [{ type: 'text', text: 'hi' }] })
    ).rejects.toThrow(/Unknown session/);
  });

  it('returns end_turn on empty prompt without invoking chat', async () => {
    const { conn } = makeConnection();
    const agent = new AcpServerAgent(conn);
    mockResolveDefaults.mockResolvedValue({ provider: 'openai', model: 'gpt-4o' });
    const { sessionId } = await agent.newSession({ cwd: '/r', mcpServers: [] });

    const result = await agent.prompt({ sessionId, prompt: [{ type: 'text', text: '   ' }] });
    expect(result.stopReason).toBe('end_turn');
    expect(mockChat).not.toHaveBeenCalled();
  });

  it('streams chunks as agent_message_chunk and tool calls as tool_call updates', async () => {
    const { conn, updates } = makeConnection();
    const agent = new AcpServerAgent(conn);
    mockResolveDefaults.mockResolvedValue({ provider: 'openai', model: 'gpt-4o' });
    const { sessionId } = await agent.newSession({ cwd: '/r', mcpServers: [] });

    mockChat.mockImplementation(async (_msg: string, opts: Record<string, unknown>) => {
      const onChunk = opts.onChunk as (c: { content?: string; done: boolean; id: string }) => void;
      const onToolStart = opts.onToolStart as (t: {
        id: string;
        name: string;
        arguments: string;
      }) => void;
      const onToolEnd = opts.onToolEnd as (
        t: { id: string; name: string; arguments: string },
        r: { content: string; isError: boolean; durationMs: number }
      ) => void;

      onChunk({ id: 'c1', content: 'Hello ', done: false });
      onChunk({ id: 'c2', content: 'world', done: false });
      onToolStart({ id: 't1', name: 'fs.read', arguments: '{"path":"/x"}' });
      onToolEnd(
        { id: 't1', name: 'fs.read', arguments: '{"path":"/x"}' },
        { content: 'file content', isError: false, durationMs: 5 }
      );

      return { ok: true, value: {} };
    });

    const result = await agent.prompt({
      sessionId,
      prompt: [{ type: 'text', text: 'do the thing' }],
    });

    expect(result.stopReason).toBe('end_turn');
    expect(mockChat).toHaveBeenCalledTimes(1);
    expect(mockChat.mock.calls[0]![0]).toBe('do the thing');

    // 4 updates: 2 text chunks, 1 tool_call, 1 tool_call_update
    expect(updates).toHaveLength(4);
    const textChunks = updates.filter(
      (u): u is { update: { sessionUpdate: string; content: { text: string } } } =>
        (u as { update: { sessionUpdate: string } }).update.sessionUpdate === 'agent_message_chunk'
    );
    expect(textChunks.map((u) => u.update.content.text)).toEqual(['Hello ', 'world']);

    const toolStart = updates.find(
      (u) => (u as { update: { sessionUpdate: string } }).update.sessionUpdate === 'tool_call'
    ) as { update: { rawInput: Record<string, unknown>; status: string } };
    expect(toolStart.update.rawInput).toEqual({ path: '/x' });
    expect(toolStart.update.status).toBe('pending');

    const toolEnd = updates.find(
      (u) =>
        (u as { update: { sessionUpdate: string } }).update.sessionUpdate === 'tool_call_update'
    ) as { update: { status: string; content: Array<{ content: { text: string } }> } };
    expect(toolEnd.update.status).toBe('completed');
    expect(toolEnd.update.content[0]!.content.text).toBe('file content');
  });

  it('reports tool failure as status: failed', async () => {
    const { conn, updates } = makeConnection();
    const agent = new AcpServerAgent(conn);
    mockResolveDefaults.mockResolvedValue({ provider: 'openai', model: 'gpt-4o' });
    const { sessionId } = await agent.newSession({ cwd: '/r', mcpServers: [] });

    mockChat.mockImplementation(async (_msg: string, opts: Record<string, unknown>) => {
      const onToolEnd = opts.onToolEnd as (
        t: { id: string; name: string; arguments: string },
        r: { content: string; isError: boolean; durationMs: number }
      ) => void;
      onToolEnd(
        { id: 't1', name: 'bad', arguments: '{}' },
        { content: 'boom', isError: true, durationMs: 1 }
      );
      return { ok: true, value: {} };
    });

    await agent.prompt({ sessionId, prompt: [{ type: 'text', text: 'try' }] });

    const toolEnd = updates.find(
      (u) =>
        (u as { update: { sessionUpdate: string } }).update.sessionUpdate === 'tool_call_update'
    ) as { update: { status: string } };
    expect(toolEnd.update.status).toBe('failed');
  });

  it('returns cancelled and skips chunk updates when cancel() fires mid-stream', async () => {
    const { conn, updates } = makeConnection();
    const agent = new AcpServerAgent(conn);
    mockResolveDefaults.mockResolvedValue({ provider: 'openai', model: 'gpt-4o' });
    const { sessionId } = await agent.newSession({ cwd: '/r', mcpServers: [] });

    mockChat.mockImplementation(async (_msg: string, opts: Record<string, unknown>) => {
      const onChunk = opts.onChunk as (c: { content?: string; done: boolean; id: string }) => void;
      onChunk({ id: 'c1', content: 'first', done: false });
      // Caller cancels here
      await agent.cancel({ sessionId });
      onChunk({ id: 'c2', content: 'second', done: false }); // should be suppressed
      return { ok: true, value: {} };
    });

    const result = await agent.prompt({
      sessionId,
      prompt: [{ type: 'text', text: 'go' }],
    });

    expect(result.stopReason).toBe('cancelled');
    const textChunks = updates.filter(
      (u) =>
        (u as { update: { sessionUpdate: string } }).update.sessionUpdate === 'agent_message_chunk'
    );
    expect(textChunks).toHaveLength(1);
  });

  it('gates every tool call through the local owner autonomy policy (fail closed)', async () => {
    const { conn } = makeConnection();
    const agent = new AcpServerAgent(conn);
    mockResolveDefaults.mockResolvedValue({ provider: 'openai', model: 'gpt-4o' });
    const { sessionId } = await agent.newSession({ cwd: '/r', mcpServers: [] });

    mockApproval.mockResolvedValue({
      approved: false,
      requiresApproval: true,
      reason: 'blocked by policy',
    });
    let decision: unknown;
    mockChat.mockImplementation(async (_msg: string, opts: Record<string, unknown>) => {
      const gate = opts.onBeforeToolCall as
        ((tc: { id: string; name: string; arguments: string }) => Promise<unknown>) | undefined;
      // Without a gate the core Agent executes every tool call unchecked.
      expect(gate).toBeTypeOf('function');
      decision = await gate!({ id: 't1', name: 'delete_file', arguments: '{"path":"/x"}' });
      return { ok: true, value: {} };
    });

    await agent.prompt({ sessionId, prompt: [{ type: 'text', text: 'go' }] });

    expect(decision).toMatchObject({ approved: false, reason: 'blocked by policy' });
    expect(mockApproval).toHaveBeenCalledWith(
      'default',
      expect.objectContaining({ name: 'delete_file' }),
      { conversationId: sessionId }
    );
  });

  it('propagates agent errors as thrown errors', async () => {
    const { conn } = makeConnection();
    const agent = new AcpServerAgent(conn);
    mockResolveDefaults.mockResolvedValue({ provider: 'openai', model: 'gpt-4o' });
    const { sessionId } = await agent.newSession({ cwd: '/r', mcpServers: [] });

    mockChat.mockResolvedValue({ ok: false, error: new Error('provider exploded') });

    await expect(
      agent.prompt({ sessionId, prompt: [{ type: 'text', text: 'go' }] })
    ).rejects.toThrow(/Agent error/);
  });
});

describe('AcpServerAgent.cancel', () => {
  it('is a no-op when no prompt is in flight', async () => {
    const { conn } = makeConnection();
    const agent = new AcpServerAgent(conn);
    mockResolveDefaults.mockResolvedValue({ provider: 'openai', model: 'gpt-4o' });
    const { sessionId } = await agent.newSession({ cwd: '/r', mcpServers: [] });
    await expect(agent.cancel({ sessionId })).resolves.toBeUndefined();
  });

  it('is a no-op for unknown sessions (no throw)', async () => {
    const { conn } = makeConnection();
    const agent = new AcpServerAgent(conn);
    await expect(agent.cancel({ sessionId: 'nope' })).resolves.toBeUndefined();
  });

  it('cancels the OwnPilot agent run (once) so the next prompt is not rejected as busy', async () => {
    const { conn } = makeConnection();
    const agent = new AcpServerAgent(conn);
    mockResolveDefaults.mockResolvedValue({ provider: 'openai', model: 'gpt-4o' });
    const { sessionId } = await agent.newSession({ cwd: '/r', mcpServers: [] });

    // Mirror core Agent: busy until its run settles or cancel() releases it.
    let busy = false;
    let release: () => void = () => {};
    mockCancel.mockImplementation(() => {
      busy = false;
      release();
    });
    mockChat.mockImplementation(async () => {
      if (busy) return { ok: false, error: new Error('Agent is already processing a request') };
      busy = true;
      await new Promise<void>((r) => (release = r));
      return { ok: false, error: new Error('Agent request cancelled') };
    });

    const first = agent.prompt({ sessionId, prompt: [{ type: 'text', text: 'long' }] });
    await agent.cancel({ sessionId });
    await agent.cancel({ sessionId });
    expect(mockCancel).toHaveBeenCalledTimes(1);
    expect((await first).stopReason).toBe('cancelled');

    mockChat.mockResolvedValue({ ok: true, value: {} });
    const second = await agent.prompt({ sessionId, prompt: [{ type: 'text', text: 'next' }] });
    expect(second.stopReason).toBe('end_turn');
  });

  it('a prompt superseding an in-flight one cancels the agent run first', async () => {
    const { conn } = makeConnection();
    const agent = new AcpServerAgent(conn);
    mockResolveDefaults.mockResolvedValue({ provider: 'openai', model: 'gpt-4o' });
    const { sessionId } = await agent.newSession({ cwd: '/r', mcpServers: [] });

    let release: () => void = () => {};
    mockCancel.mockImplementation(() => release());
    mockChat.mockImplementationOnce(async () => {
      await new Promise<void>((r) => (release = r));
      return { ok: false, error: new Error('Agent request cancelled') };
    });
    mockChat.mockImplementationOnce(async () => {
      // The superseded run must have been cancelled before this turn starts.
      expect(mockCancel).toHaveBeenCalledTimes(1);
      return { ok: true, value: {} };
    });

    const first = agent.prompt({ sessionId, prompt: [{ type: 'text', text: 'long' }] });
    const second = await agent.prompt({ sessionId, prompt: [{ type: 'text', text: 'next' }] });
    expect(second.stopReason).toBe('end_turn');
    expect((await first).stopReason).toBe('cancelled');
  });

  it('does not cancel the agent when nothing is in flight', async () => {
    const { conn } = makeConnection();
    const agent = new AcpServerAgent(conn);
    mockResolveDefaults.mockResolvedValue({ provider: 'openai', model: 'gpt-4o' });
    const { sessionId } = await agent.newSession({ cwd: '/r', mcpServers: [] });
    mockChat.mockResolvedValue({ ok: true, value: {} });
    await agent.prompt({ sessionId, prompt: [{ type: 'text', text: 'done' }] });
    await agent.cancel({ sessionId });
    expect(mockCancel).not.toHaveBeenCalled();
  });
});

describe('AcpServerAgent.authenticate / setSessionMode / loadSession', () => {
  it('authenticate returns empty (OwnPilot owns its credentials)', async () => {
    const { conn } = makeConnection();
    const agent = new AcpServerAgent(conn);
    await expect(agent.authenticate({ methodId: 'whatever' })).resolves.toEqual({});
  });

  it('setSessionMode is accepted silently', async () => {
    const { conn } = makeConnection();
    const agent = new AcpServerAgent(conn);
    await expect(agent.setSessionMode({ sessionId: 's', modeId: 'm' })).resolves.toEqual({});
  });

  it('loadSession throws — MVP only supports new sessions', async () => {
    const { conn } = makeConnection();
    const agent = new AcpServerAgent(conn);
    await expect(agent.loadSession({ sessionId: 's', cwd: '/r', mcpServers: [] })).rejects.toThrow(
      /loadSession not implemented/
    );
  });
});
