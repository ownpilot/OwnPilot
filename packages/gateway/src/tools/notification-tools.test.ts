import { beforeEach, describe, expect, it, vi } from 'vitest';

const mockNotifyOwner = vi.hoisted(() => vi.fn());
vi.mock('../services/notification-router.js', () => ({ notifyOwner: mockNotifyOwner }));

import { executeNotificationTool } from './notification-tools.js';

const send = (args: Record<string, unknown>) =>
  executeNotificationTool('send_user_notification', args);

describe('send_user_notification', () => {
  beforeEach(() => mockNotifyOwner.mockReset().mockResolvedValue(['telegram', 'web']));

  it.each([
    [undefined, '💬 Hi', 'low', 'info'],
    ['medium', 'ℹ️ Hi', 'normal', 'info'],
    ['high', '⚠️ Hi', 'high', 'warning'],
  ])('with urgency %s sends %s', async (urgency, text, priority, type) => {
    const result = await send({ message: 'Hi', urgency });
    expect(mockNotifyOwner).toHaveBeenCalledWith(text, { source: 'assistant', priority, type });
    expect(result).toMatchObject({ success: true, result: { delivered: ['telegram', 'web'] } });
  });

  it('says so when nobody was reached', async () => {
    mockNotifyOwner.mockResolvedValue([]);
    const result = await send({ message: 'Hi' });
    expect(result.success).toBe(false);
    expect(result.error).toContain('Not delivered');
  });

  it.each([{}, { message: '' }, { message: '  ' }])('needs a message: %j', async (args) => {
    expect(await send(args)).toEqual({ success: false, error: 'Message is required' });
    expect(mockNotifyOwner).not.toHaveBeenCalled();
  });

  it('knows no other tool', async () => {
    expect((await executeNotificationTool('unknown', { message: 'Hi' })).success).toBe(false);
  });
});
