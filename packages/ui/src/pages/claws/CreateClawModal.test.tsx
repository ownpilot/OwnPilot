// @vitest-environment happy-dom

import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, hasText, render } from '../../test-harness';

const generate = vi.hoisted(() => vi.fn());
vi.mock('../../api/endpoints/chat', () => ({ chatApi: { generate } }));
vi.mock('../../api/endpoints/settings', () => ({
  settingsApi: { get: vi.fn().mockRejectedValue(new Error('offline')) },
}));
vi.mock('../../api/endpoints/claws', () => ({
  clawsApi: { presets: vi.fn().mockResolvedValue({ presets: [] }), create: vi.fn() },
}));
vi.mock('../../api/endpoints/extensions', () => ({
  extensionsApi: { list: vi.fn().mockResolvedValue([]) },
}));
vi.mock('../../components/ToastProvider', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() }),
}));

import { CreateClawModal } from './CreateClawModal';

afterEach(cleanup);

describe('CreateClawModal', () => {
  it('shows an AI suggestion for the mission, with the model chosen by the gateway', async () => {
    generate.mockResolvedValue({ message: 'Watch the news' });
    const container = render(<CreateClawModal onClose={() => {}} onCreated={() => {}} />);
    await flushAsyncUpdates();

    const name = container.querySelector<HTMLInputElement>(
      'input[type="text"], input:not([type])'
    )!;
    await act(async () => {
      const setValue = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
      setValue.call(name, 'News watcher');
      name.dispatchEvent(new Event('input', { bubbles: true }));
    });

    const button = [...container.querySelectorAll('button')].find((b) =>
      /AI assist/.test(b.textContent ?? '')
    );
    await act(async () => button!.click());
    await flushAsyncUpdates();

    const body = generate.mock.calls[0]![0];
    expect(body.message).toContain('claw mission designer');
    expect(body).not.toHaveProperty('provider');
    expect(body).not.toHaveProperty('model');
    expect(hasText(container, 'Watch the news')).toBe(true);
  });
});
