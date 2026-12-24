import { beforeEach, describe, expect, it, vi } from 'vitest';
const mocks = vi.hoisted(() => ({ generate: vi.fn(), get: vi.fn(), post: vi.fn() }));
vi.mock('../../api/endpoints/chat', () => ({ chatApi: { generate: mocks.generate } }));
vi.mock('../../api/endpoints/settings', () => ({ settingsApi: { get: mocks.get } }));
vi.mock('../../api/client', () => ({ apiClient: { post: mocks.post } }));
let aiGenerate: (typeof import('./ai-helper'))['aiGenerate'];
beforeEach(async () => {
  vi.resetAllMocks();
  vi.resetModules();
  mocks.get.mockResolvedValue({
    defaultProvider: 'configured-provider',
    defaultModel: 'configured-model',
  });
  mocks.generate.mockResolvedValue({ message: 'API suggestion' });
  ({ aiGenerate } = await import('./ai-helper'));
});

describe('Wizard AI generation', () => {
  it('uses isolated generation with server defaults and forwards cancellation', async () => {
    mocks.generate.mockResolvedValue({ message: '  Generated suggestion  ' });
    const controller = new AbortController();
    expect(await aiGenerate('Design a task.', controller.signal)).toBe('Generated suggestion');
    expect(mocks.generate).toHaveBeenCalledWith(
      { message: 'Design a task.' },
      { signal: controller.signal }
    );
    expect(mocks.post).not.toHaveBeenCalled();
  });
  it('propagates model failures rather than returning an empty suggestion', async () => {
    mocks.generate.mockRejectedValue(new Error('No configured model'));
    await expect(aiGenerate('Design a task.')).rejects.toThrow('No configured model');
  });
  it('preserves the existing CLI wizard path when the default provider uses a CLI subscription', async () => {
    mocks.get.mockResolvedValue({ defaultProvider: 'cli-codex', defaultModel: 'default' });
    mocks.post.mockResolvedValue({ message: 'CLI suggestion' });
    const { aiGenerate: generate } = await import('./ai-helper');
    expect(await generate('Design a task.')).toBe('CLI suggestion');
    expect(mocks.post).toHaveBeenCalledWith(
      '/chat',
      expect.objectContaining({ provider: 'cli-codex', model: 'default', stream: false }),
      expect.any(Object)
    );
    expect(mocks.generate).not.toHaveBeenCalled();
  });
});
