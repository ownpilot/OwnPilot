import { describe, it, expect, vi, beforeEach } from 'vitest';

const mockChannelService = vi.hoisted(() => ({
  getChannel: vi.fn(),
  processIncomingMessage: vi.fn(async () => {}),
}));

vi.mock('@ownpilot/core/channels', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  getChannelService: () => mockChannelService,
  hasChannelService: () => true,
}));

import { WebChatChannelAPI } from '../channels/plugins/webchat/webchat-api.js';
import { initWebChatHandler, handleWebChatMessage } from './webchat-handler.js';
import { sessionManager } from './session.js';

function fakeSocket() {
  return { readyState: 1, bufferedAmount: 0, send: vi.fn(), close: vi.fn(), on: vi.fn() };
}
const frames = (s: ReturnType<typeof fakeSocket>) => s.send.mock.calls.map((c) => String(c[0]));

describe('webchat-handler', () => {
  let api: WebChatChannelAPI;

  beforeEach(async () => {
    vi.clearAllMocks();
    for (const s of sessionManager.getAll()) sessionManager.remove(s.id);
    api = new WebChatChannelAPI({});
    await api.connect();
    mockChannelService.getChannel.mockImplementation((id: string) =>
      id === 'channel.webchat' ? api : undefined
    );
    initWebChatHandler();
  });

  describe('outbound send function (F151)', () => {
    it('delivers a reply only to the owning WS session', async () => {
      const a = fakeSocket();
      const b = fakeSocket();
      const sa = sessionManager.create(a as never);
      sessionManager.create(b as never);

      await api.sendMessage({ platformChatId: sa.id, text: 'for-A' } as never);

      expect(frames(a).filter((f) => f.includes('for-A'))).toHaveLength(1);
      expect(b.send).not.toHaveBeenCalled();
    });

    it('drops (never broadcasts) a reply whose WS session has disconnected', async () => {
      const a = fakeSocket();
      const b = fakeSocket();
      const sa = sessionManager.create(a as never);
      sessionManager.create(b as never);
      sessionManager.removeBySocket(a as never);

      await api.sendMessage({ platformChatId: sa.id, text: 'private-A' } as never);
      await api.sendTyping(sa.id);

      expect(a.send).not.toHaveBeenCalled();
      expect(b.send).not.toHaveBeenCalled();
    });
  });

  describe('handleWebChatMessage', () => {
    it('binds the conversation to the sender WS session, ignoring payload.sessionId', async () => {
      await handleWebChatMessage({ text: ' hi ', sessionId: 'someone-else' }, 'ws-a');

      const [msg] = mockChannelService.processIncomingMessage.mock.calls[0]! as unknown as [
        { platformChatId: string; sender: { platformUserId: string }; text: string },
      ];
      expect(msg.platformChatId).toBe('ws-a');
      expect(msg.sender.platformUserId).toBe('ws-a');
      expect(msg.text).toBe('hi');
      expect(api.getActiveSessions().has('ws-a')).toBe(true);
      expect(api.getActiveSessions().has('someone-else')).toBe(false);
    });

    it('ignores empty messages', async () => {
      await handleWebChatMessage({ text: '   ', sessionId: '' }, 'ws-a');
      expect(mockChannelService.processIncomingMessage).not.toHaveBeenCalled();
    });

    it('ignores non-string text payloads without throwing', async () => {
      await expect(
        handleWebChatMessage({ text: 123 as unknown as string, sessionId: 's1' }, 'ws-a')
      ).resolves.toBeUndefined();
      expect(mockChannelService.processIncomingMessage).not.toHaveBeenCalled();
    });
  });
});
