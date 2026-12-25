/**
 * A message that matches no skill keyword (another language, for instance)
 * carries no skill instructions. The prompt then tells the model to read them
 * with a tool, so that exact call has to work on an agent's own registry.
 */
import { describe, expect, it, vi } from 'vitest';

const skill = {
  id: 'ext-1',
  name: 'parcel-tracker',
  description: 'Tracks parcels',
  manifest: {
    name: 'parcel-tracker',
    description: 'Tracks parcels',
    system_prompt: 'Track every parcel.',
    tools: [],
  },
};
const stored = new Map<string, unknown>();

vi.mock('@ownpilot/core/services', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hasMemoryService: () => false,
  getExtensionService: () => ({
    getEnabledMetadata: () => [{ ...skill, format: 'ownpilot', toolNames: [] }],
    getSystemPromptSections: () => [],
    getSystemPromptSectionsForIds: () => [],
  }),
}));
vi.mock('../../services/extension/service.js', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  getExtensionService: () => ({ getById: () => null, getAll: () => [skill] }),
}));
vi.mock('../../assistant/index.js', () => ({
  buildEnhancedSystemPrompt: async (prompt: string) => ({
    prompt,
    stats: { memoriesUsed: 0, goalsUsed: 0 },
  }),
}));
vi.mock('../../db/repositories/souls.js', () => ({
  SoulsRepository: class {
    getByAgentId = async () => null;
  },
}));
vi.mock('../../services/tool/permission.js', () => ({
  checkToolPermission: async () => ({ allowed: true }),
}));

import { ToolRegistry } from '@ownpilot/core/tools';
import type { NormalizedMessage } from '@ownpilot/core/services';
import { createContextInjectionMiddleware } from '../../services/middleware/context-injection.js';
import { registerGatewayTools } from './core-registration.js';
import { executeUseTool } from './meta-executors.js';

describe('skill lookup', () => {
  it('the call named in the prompt returns the instructions', async () => {
    let prompt = 'You are OwnPilot.';
    stored.set('agent', {
      getConversation: () => ({ id: 'c', systemPrompt: prompt, messages: [] }),
      updateSystemPrompt: (p: string) => {
        prompt = p;
      },
    });
    const ctx = {
      get: (k: string) => stored.get(k),
      set: (k: string, v: unknown) => stored.set(k, v),
      addWarning: (w: string) => expect.unreachable(w),
    } as never;
    const message = { content: 'kargom nerede', metadata: {} } as NormalizedMessage;
    await createContextInjectionMiddleware()(message, ctx, async () => ({}) as never);

    expect(prompt).toContain('- parcel-tracker: Tracks parcels');
    const tool = /use_tool\("([^"]+)"/.exec(prompt)![1]!;

    const registry = new ToolRegistry();
    registerGatewayTools(registry, 'default', false);
    const result = await executeUseTool(
      registry,
      { tool_name: tool, arguments: { skillId: 'parcel-tracker' } },
      { userId: 'default' } as never
    );
    expect(result.isError, JSON.stringify(result.content)).toBeFalsy();
    expect(JSON.stringify(result.content)).toContain('Track every parcel.');
    expect(registry.has('core.skill_install')).toBe(false);
  });
});
