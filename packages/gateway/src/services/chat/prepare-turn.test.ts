import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({ workspace: '', create: vi.fn(), add: vi.fn() }));
vi.mock('../../db/repositories/index.js', () => ({
  ChatRepository: class {
    getConversationWithMessages = async () => null;
    getOrCreateConversation = h.create;
    addMessage = h.add;
  },
}));
vi.mock('../../db/repositories/execution-permissions.js', () => ({
  executionPermissionsRepo: { get: async () => ({}) },
}));
vi.mock('../../workspace/file-workspace.js', () => ({
  getOrCreateSessionWorkspacePath: () => h.workspace,
}));
vi.mock('../../ws/server.js', () => ({ wsGateway: { broadcast: vi.fn() } }));
vi.mock('../agent/service.js', () => ({
  getWorkspaceContext: (workspaceDir: string) => ({ workspaceDir }),
}));

const { prepareTurn } = await import('./prepare-turn.js');

beforeAll(async () => {
  h.workspace = await mkdtemp(join(tmpdir(), 'turn-'));
});
afterAll(() => rm(h.workspace, { recursive: true, force: true }));

it('stores the message that the model gets, and names the conversation after the question', async () => {
  h.create.mockResolvedValue({ id: 'c1', title: 't' });
  const agent = {
    getConversation: () => ({ id: 'c1', systemPrompt: 'You help.' }),
    updateSystemPrompt: vi.fn(),
    setWorkspaceDir: vi.fn(),
    setExecutionPermissions: vi.fn(),
  };
  const turn = await prepareTurn(
    agent as never,
    {
      message: 'What does it say?',
      attachments: [
        {
          type: 'file',
          filename: 'a.txt',
          mimeType: 'text/plain',
          data: Buffer.from('ten apples').toString('base64'),
        },
      ],
    } as never,
    { provider: 'p', model: 'm' }
  );

  expect(turn!.message).toContain('ten apples\n[End of file]\n\nWhat does it say?');
  expect(h.add).toHaveBeenCalledWith(
    expect.objectContaining({
      content: turn!.message,
      attachments: [{ type: 'file', filename: 'a.txt', mimeType: 'text/plain', size: 10 }],
    })
  );
  expect(h.create.mock.calls[0]![1].title).toBe('What does it say?');
});
