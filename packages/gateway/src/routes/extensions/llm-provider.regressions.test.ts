/**
 * Local-provider base URL for audit/eval/generate (F1264).
 * Mirrors the audit proofs in .temp_files/prove_F1264_ext_llm_local_provider_baseurl.test.ts.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';

const m = vi.hoisted(() => ({
  provider: 'my-local-llm',
  created: [] as Array<{ provider: string; apiKey: string; baseUrl?: string }>,
}));
vi.mock('@ownpilot/core/agent', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    createProvider: (cfg: { provider: string; apiKey: string; baseUrl?: string }) => {
      m.created.push(cfg);
      return { complete: async () => ({ ok: false, error: { message: 'stop' } }) };
    },
  };
});
vi.mock('../../routes/settings.js', () => ({
  resolveDefaultProviderAndModel: async () => ({ provider: m.provider, model: 'm' }),
}));
vi.mock('../../services/app-settings.js', () => ({ getApiKey: async () => 'catalogue-key' }));
vi.mock('../../services/auth/oauth-flow.js', () => ({
  resolveAuthForRequest: async () => undefined,
}));

vi.mock('../../db/repositories/index.js', () => {
  const local = {
    id: 'my-local-llm',
    name: 'my-local-llm',
    apiKey: 'local-secret',
    baseUrl: 'http://127.0.0.1:1234',
  };
  return {
    modelConfigsRepo: { getUserProviderConfig: async () => null, getProvider: async () => null },
    localProvidersRepo: {
      getProvider: async (id: string) => (id === 'my-local-llm' ? local : null),
      getProviderSync: (id: string) => (id === 'my-local-llm' ? local : null),
    },
  };
});
vi.mock('../../services/extension/accessor.js', () => ({
  getGatewayExtensionService: () => ({
    getById: () => ({
      id: 'e1',
      userId: 'default',
      name: 'n',
      manifest: { id: 'e1', name: 'n', version: '1', description: 'd', tools: [] },
    }),
    getSystemPromptSectionsForIds: () => [],
  }),
}));

import { auditRoutes } from './audit.js';
import { evalRoutes } from './eval.js';
import { generationRoutes } from './generation.js';

const check = (fn: () => void) => fn();
const app = new Hono()
  .route('/x', auditRoutes)
  .route('/x', evalRoutes)
  .route('/x', generationRoutes);
const post = (p: string, body: unknown) =>
  app.request(`/x${p}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('F1264 local provider base URL in extension LLM routes', () => {
  beforeEach(() => {
    m.created.length = 0;
    m.provider = 'my-local-llm';
  });
  const routes: Array<[string, string, unknown]> = [
    ['audit', '/e1/audit', {}],
    ['eval/run', '/e1/eval/run', { query: 'hi', withSkill: false }],
    ['generate', '/generate', { description: 'a tool' }],
    ['generate-skill', '/generate-skill', { description: 'a skill' }],
  ];
  it('CONTROL: a catalogue provider keeps its configured base URL', async () => {
    m.provider = 'openai';
    await post('/e1/eval/run', { query: 'hi', withSkill: false });
    expect(m.created[0]?.baseUrl).toMatch(/^https:\/\/api\.openai\.com/);
  });
  for (const [name, p, body] of routes) {
    it(`${name} points the client at the local server`, async () => {
      await post(p, body);
      check(() => {
        expect(m.created.length).toBe(1);
        expect(m.created[0]!.baseUrl).toBe('http://127.0.0.1:1234/v1');
      });
    });
  }
});
