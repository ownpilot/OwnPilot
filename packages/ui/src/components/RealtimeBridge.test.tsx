// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = vi.hoisted(() => new Map<string, Array<(data: unknown) => void>>());
const toast = vi.hoisted(() => ({
  info: vi.fn(),
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
}));
const notify = vi.hoisted(() => vi.fn());

vi.mock('../hooks/useWebSocket', () => {
  const subscribe = (event: string, handler: (data: unknown) => void) => {
    handlers.set(event, [...(handlers.get(event) ?? []), handler]);
    return () => handlers.delete(event);
  };
  return { useGateway: () => ({ subscribe }) };
});
vi.mock('../hooks/useDesktopNotifications', () => ({
  useDesktopNotifications: () => ({ notify }),
}));
vi.mock('./ToastProvider', () => ({ useToast: () => toast }));
vi.mock('../api/client', () => ({ apiClient: { addOnError: () => () => {} } }));

import { cleanup, render } from '../test-harness';
import { RealtimeBridge } from './RealtimeBridge';

const receive = (data: unknown) => handlers.get('system:notification')?.forEach((h) => h(data));

describe('RealtimeBridge notifications', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    handlers.clear();
    render(<RealtimeBridge onBadgeUpdate={vi.fn()} />);
  });
  afterEach(cleanup);

  it('shows a notification in its kind, also on the desktop', () => {
    receive({ type: 'warning', message: 'Dentist: at 15:00', action: 'reminder' });
    expect(toast.warning).toHaveBeenCalledWith('Dentist: at 15:00');
    expect(notify).toHaveBeenCalledWith(
      'OwnPilot',
      expect.objectContaining({ body: 'Dentist: at 15:00' })
    );
  });

  it('leaves the desktop notification of a channel message to that message', () => {
    receive({ type: 'info', message: 'New message from Ada', action: 'channel:message' });
    expect(toast.info).toHaveBeenCalled();
    expect(notify).not.toHaveBeenCalled();
  });
});
