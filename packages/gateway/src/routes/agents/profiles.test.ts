import { beforeEach, describe, expect, it, vi } from 'vitest';
import { Hono } from 'hono';
const mocks = vi.hoisted(() => ({ page: vi.fn(), count: vi.fn(), profiles: vi.fn() }));
vi.mock('../../db/repositories/agents/index.js', () => ({
  agentsRepo: { getDirectoryPage: mocks.page, countDirectory: mocks.count },
}));
vi.mock('../../db/repositories/souls.js', () => ({
  getSoulsRepository: () => ({ listByAgentIds: mocks.profiles }),
}));
vi.mock('../../services/agent/cache.js', () => ({
  resolveRecordTools: (config: { tools?: string[] }) => ({ tools: config.tools ?? [] }),
}));
import { profileDirectoryRoutes } from './profiles.js';
const record = (id: string, hasChatProfile = true) => ({
  id,
  name: id,
  provider: 'configured',
  model: 'model',
  config: { tools: ['create_note'] },
  createdAt: new Date('2026-10-26T12:00:00Z'),
  updatedAt: new Date('2026-10-26T12:00:00Z'),
  hasChatProfile,
});
beforeEach(() => {
  vi.resetAllMocks();
  mocks.page.mockResolvedValue([record('chat'), record('shared'), record('orphan', false)]);
  mocks.count.mockResolvedValue(3);
  mocks.profiles.mockResolvedValue([
    { agentId: 'shared', identity: { name: 'Shared' } },
    { agentId: 'orphan', identity: { name: 'Legacy' } },
  ]);
});
const request = (query = '') =>
  new Hono().route('/profiles', profileDirectoryRoutes).request('/profiles' + query);
describe('Profile directory', () => {
  it('returns one item per identity with both a chat profile and an identity', async () => {
    const response = await request();
    expect(response.status).toBe(200);
    const { data } = await response.json();
    expect(data.items.map((item: { id: string }) => item.id)).toEqual(['chat', 'shared', 'orphan']);
    expect(data.items[0]).toMatchObject({
      identity: null,
      hasChatProfile: true,
      tools: ['create_note'],
    });
    expect(data.items[1].identity.agentId).toBe('shared');
    expect(data.items[2]).toMatchObject({
      hasChatProfile: false,
      identity: { agentId: 'orphan' },
    });
    expect(mocks.profiles).toHaveBeenCalledExactlyOnceWith(['chat', 'shared', 'orphan']);
  });
  it('filters before pagination and reports the remaining pages', async () => {
    mocks.page.mockResolvedValue([record('shared')]);
    mocks.count.mockResolvedValue(205);
    const { data } = await (
      await request('?kind=identity&search=review&limit=1&offset=100')
    ).json();
    expect(mocks.page).toHaveBeenCalledWith(1, 100, { kind: 'identity', search: 'review' });
    expect(mocks.count).toHaveBeenCalledWith({ kind: 'identity', search: 'review' });
    expect(data).toMatchObject({ total: 205, offset: 100, limit: 1, hasMore: true });
  });
  it.each(['?kind=invalid', '?search=' + 'x'.repeat(201)])(
    'rejects invalid directory input %s',
    async (query) => {
      expect((await request(query)).status).toBe(400);
      expect(mocks.page).not.toHaveBeenCalled();
    }
  );
  it('reports an identity that cannot be read instead of showing the profile as chat-only', async () => {
    mocks.profiles.mockRejectedValue(new Error('Identities unavailable'));
    const response = await request();
    expect(response.status).toBe(500);
    expect((await response.json()).error.message).toBe('Identities unavailable');
  });
  it('stops pagination at the bounded offset instead of returning an endlessly repeated page', async () => {
    mocks.count.mockResolvedValue(20000);
    const { data } = await (await request('?offset=10000')).json();
    expect(data.hasMore).toBe(false);
  });
});
