// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup, render } from '../../../test-harness';
import { useAgentStatus } from './useAgentStatus';

const { subscribe, unsubscribe } = vi.hoisted(() => {
  const unsubscribe = vi.fn();
  return { unsubscribe, subscribe: vi.fn((_event: string, _handler: () => void) => unsubscribe) };
});
vi.mock('../../../hooks/useWebSocket', () => ({
  useGateway: () => ({ subscribe, status: 'connected' }),
}));

afterEach(cleanup);

it('calls back after a heartbeat until it is unmounted', () => {
  const onUpdate = vi.fn();
  function Probe() {
    return <p>{useAgentStatus(onUpdate).isConnected ? 'live' : 'offline'}</p>;
  }
  const page = render(<Probe />);
  expect(page.textContent).toBe('live');
  expect(subscribe).toHaveBeenCalledWith('soul:heartbeat:completed', expect.any(Function));

  subscribe.mock.calls[0]![1]();
  expect(onUpdate).toHaveBeenCalledTimes(1);

  cleanup();
  expect(unsubscribe).toHaveBeenCalled();
});
