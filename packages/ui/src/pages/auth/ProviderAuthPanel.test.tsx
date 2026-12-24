// @vitest-environment happy-dom
import { act, StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '../../test-harness';
import { ProviderAuthPanel } from './ProviderAuthPanel';
import type {
  DeviceFlowStart,
  ProviderAuthInfo,
  ProviderOAuthOverride,
} from '../../api/endpoints/providerAuth';

const api = vi.hoisted(() => ({
  listProviders: vi.fn(),
  startDeviceFlow: vi.fn(),
  pollDeviceFlow: vi.fn(),
  getConfig: vi.fn(),
  setConfig: vi.fn(),
  clearConfig: vi.fn(),
  signOut: vi.fn(),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('../../api/endpoints/providerAuth', () => ({ providerAuthApi: api }));
vi.mock('../../components/ToastProvider', () => ({ useToast: () => toast }));
const entries: ProviderAuthInfo[] = ['fixture-a', 'fixture-b'].map((provider) => ({
  provider,
  oauthCapable: true,
  oauthReady: true,
}));
const stored: ProviderOAuthOverride = {
  clientId: 'stored-client',
  deviceCodeUrl: 'https://auth.example/device',
  tokenUrl: 'https://auth.example/token',
  scopes: ['models'],
};
const start = (provider = 'fixture-a', expiresIn = 60): DeviceFlowStart => ({
  provider,
  userCode: `CODE-${provider}`,
  verificationUri: 'https://auth.example/verify',
  expiresIn,
  interval: 1,
});
function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<T>((yes, no) => {
    resolve = yes;
    reject = no;
  });
  return { promise, resolve, reject };
}
async function settle() {
  await act(async () => {
    for (let index = 0; index < 6; index++) await Promise.resolve();
  });
}
async function click(element: HTMLElement) {
  act(() => element.click());
  await settle();
}
function button(container: HTMLElement, name: string) {
  const element = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
    (item) => item.textContent?.trim() === name || item.getAttribute('aria-label') === name
  );
  expect(element, name).toBeDefined();
  return element!;
}
function rowButton(container: HTMLElement, provider: string, name: string) {
  const row = [...container.querySelectorAll('li')].find((item) =>
    item.textContent?.includes(provider)
  );
  expect(row, provider).toBeDefined();
  return button(row! as HTMLElement, name);
}
const clientId = (container: HTMLElement) =>
  container.querySelector<HTMLInputElement>('input[placeholder="your-app-client-id"]')!;
function typeClient(container: HTMLElement, value: string) {
  act(() => {
    const field = clientId(container);
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function mount() {
  const container = render(<ProviderAuthPanel />);
  await settle();
  return container;
}
beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(window, 'open').mockReturnValue(null);
  api.listProviders.mockResolvedValue({ providers: entries });
  api.startDeviceFlow.mockImplementation(async (provider: string) => start(provider));
  api.pollDeviceFlow.mockImplementation(async (provider: string) => ({
    provider,
    status: 'pending',
    intervalSec: 1,
  }));
  api.getConfig.mockResolvedValue({ override: stored });
  api.setConfig.mockResolvedValue({});
  api.clearConfig.mockResolvedValue({});
  api.signOut.mockResolvedValue({ signedOut: true });
});
afterEach(() => {
  cleanup();
  vi.clearAllTimers();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe('OAuth device flow ownership', () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-10-23T10:00:00Z'));
  });
  const tick = (ms = 1000) =>
    act(async () => {
      await vi.advanceTimersByTimeAsync(ms);
    });
  async function begin(container: HTMLElement, provider = 'fixture-a') {
    await click(rowButton(container, provider, 'Sign in'));
  }

  it('completes the current flow and stops polling', async () => {
    api.pollDeviceFlow.mockResolvedValueOnce({
      provider: 'fixture-a',
      status: 'success',
      method: 'oauth2_device_code',
    });
    const container = await mount();
    await begin(container);
    expect(container.textContent).toContain('CODE-fixture-a');
    expect(window.open).toHaveBeenCalledTimes(1);
    await tick();
    expect(toast.success).toHaveBeenCalledWith('Signed in to fixture-a');
    expect(api.pollDeviceFlow).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('cancels a scheduled poll before it starts', async () => {
    const container = await mount();
    await begin(container);
    await click(button(container, 'Cancel'));
    await tick(10000);
    expect(api.pollDeviceFlow).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain('CODE-fixture-a');
  });

  it('does not restart a cancelled poll when its in-flight result says pending', async () => {
    const old = deferred<object>();
    api.pollDeviceFlow.mockReturnValueOnce(old.promise);
    const container = await mount();
    await begin(container);
    await tick();
    expect(api.pollDeviceFlow).toHaveBeenCalledTimes(1);
    await click(button(container, 'Cancel'));
    await act(async () =>
      old.resolve({ provider: 'fixture-a', status: 'pending', intervalSec: 1 })
    );
    await tick();
    expect(api.pollDeviceFlow).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('keeps a new provider flow when the cancelled old poll succeeds', async () => {
    const old = deferred<object>();
    api.pollDeviceFlow.mockReturnValueOnce(old.promise);
    const container = await mount();
    await begin(container);
    await tick();
    await click(button(container, 'Cancel'));
    await begin(container, 'fixture-b');
    await act(async () =>
      old.resolve({ provider: 'fixture-a', status: 'success', method: 'oauth2_device_code' })
    );
    expect(container.textContent).toContain('CODE-fixture-b');
    expect(toast.success).not.toHaveBeenCalledWith('Signed in to fixture-a');
    await tick();
    expect(api.pollDeviceFlow.mock.calls.at(-1)?.[0]).toBe('fixture-b');
  });

  it('keeps a new provider flow when the cancelled old poll rejects', async () => {
    const old = deferred<object>();
    api.pollDeviceFlow.mockReturnValueOnce(old.promise);
    const container = await mount();
    await begin(container);
    await tick();
    await click(button(container, 'Cancel'));
    await begin(container, 'fixture-b');
    await act(async () => old.reject(new Error('retired poll error')));
    expect(container.textContent).toContain('CODE-fixture-b');
    expect(toast.error).not.toHaveBeenCalled();
  });

  it('does not open a tab or create a timer after a pending start is unmounted', async () => {
    const old = deferred<DeviceFlowStart>();
    api.startDeviceFlow.mockReturnValueOnce(old.promise);
    const container = await mount();
    await begin(container);
    cleanup();
    await act(async () => old.resolve(start()));
    expect(window.open).not.toHaveBeenCalled();
    expect(vi.getTimerCount()).toBe(0);
  });

  it('does not recreate a timer after an active poll is unmounted', async () => {
    const old = deferred<object>();
    api.pollDeviceFlow.mockReturnValueOnce(old.promise);
    const container = await mount();
    await begin(container);
    await tick();
    cleanup();
    await act(async () =>
      old.resolve({ provider: 'fixture-a', status: 'pending', intervalSec: 1 })
    );
    expect(vi.getTimerCount()).toBe(0);
  });

  it('expires at the exact deadline without issuing a new poll', async () => {
    api.startDeviceFlow.mockResolvedValueOnce(start('fixture-a', 1));
    const container = await mount();
    await begin(container);
    await tick();
    expect(api.pollDeviceFlow).not.toHaveBeenCalled();
    expect(container.textContent).not.toContain('CODE-fixture-a');
    expect(toast.error).toHaveBeenCalledWith('Device code expired before authorization completed');
  });

  it.each(['denied', 'expired', 'error'])('terminates a current %s result', async (status) => {
    api.pollDeviceFlow.mockResolvedValueOnce({ provider: 'fixture-a', status });
    const container = await mount();
    await begin(container);
    await tick();
    expect(container.textContent).not.toContain('CODE-fixture-a');
    expect(toast.error).toHaveBeenCalledTimes(1);
    expect(vi.getTimerCount()).toBe(0);
  });

  it('permits retry after a current start error', async () => {
    api.startDeviceFlow.mockRejectedValueOnce(new Error('start unavailable'));
    const container = await mount();
    await begin(container);
    expect(toast.error).toHaveBeenCalledWith('start unavailable');
    await begin(container);
    expect(container.textContent).toContain('CODE-fixture-a');
  });

  it('rejects an unsafe verification URL without polling', async () => {
    api.startDeviceFlow.mockResolvedValueOnce({
      ...start(),
      verificationUri: 'javascript:alert(1)',
    });
    const container = await mount();
    await begin(container);
    await tick();
    expect(window.open).not.toHaveBeenCalled();
    expect(api.pollDeviceFlow).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('Provider returned an unsafe verification URL.');
  });
});

describe('OAuth config and data ownership', () => {
  const open = async (container: HTMLElement, provider = 'fixture-a') =>
    click(rowButton(container, provider, 'Configure'));
  it('loads and saves a current config', async () => {
    const container = await mount();
    await open(container);
    expect(clientId(container).value).toBe('stored-client');
    typeClient(container, 'current-client');
    await click(button(container, 'Save'));
    expect(api.setConfig).toHaveBeenCalledWith(
      'fixture-a',
      expect.objectContaining({ ...stored, clientId: 'current-client' })
    );
    expect(clientId(container)).toBeNull();
  });

  it('clears the current configuration', async () => {
    const container = await mount();
    await open(container);
    await click(button(container, 'Clear override'));
    expect(api.clearConfig).toHaveBeenCalledWith('fixture-a');
    expect(clientId(container)).toBeNull();
  });

  it('keeps a current failed Save draft retryable', async () => {
    api.setConfig.mockRejectedValueOnce(new Error('save unavailable'));
    const container = await mount();
    await open(container);
    typeClient(container, 'retry-client');
    await click(button(container, 'Save'));
    expect(clientId(container).value).toBe('retry-client');
    expect(button(container, 'Save').disabled).toBe(false);
    await click(button(container, 'Save'));
    expect(clientId(container)).toBeNull();
  });

  it('keeps a current failed Clear retryable', async () => {
    api.clearConfig.mockRejectedValueOnce(new Error('clear unavailable'));
    const container = await mount();
    await open(container);
    await click(button(container, 'Clear override'));
    expect(clientId(container).value).toBe('stored-client');
    expect(button(container, 'Clear override').disabled).toBe(false);
    await click(button(container, 'Clear override'));
    expect(clientId(container)).toBeNull();
  });

  it('merges a delayed load without overwriting fields already edited', async () => {
    const old = deferred<object>();
    api.getConfig.mockReturnValueOnce(old.promise);
    const container = await mount();
    await open(container);
    typeClient(container, 'typed-before-read');
    await act(async () => old.resolve({ override: stored }));
    expect(clientId(container).value).toBe('typed-before-read');
    await click(button(container, 'Save'));
    expect(api.setConfig).toHaveBeenCalledWith(
      'fixture-a',
      expect.objectContaining({
        clientId: 'typed-before-read',
        deviceCodeUrl: stored.deviceCodeUrl,
      })
    );
  });

  it.each(['Save', 'Clear override'])(
    'blocks %s until existing configuration has loaded',
    async (action) => {
      const load = deferred<object>();
      api.getConfig.mockReturnValueOnce(load.promise);
      const container = await mount();
      await open(container);
      await click(button(container, action));
      expect(action === 'Save' ? api.setConfig : api.clearConfig).not.toHaveBeenCalled();
      expect(button(container, action).disabled).toBe(true);
      await act(async () => load.resolve({ override: stored }));
      expect(button(container, action).disabled).toBe(false);
    }
  );

  it('ignores an older load after the same provider editor is reopened', async () => {
    const old = deferred<object>();
    api.getConfig.mockReturnValueOnce(old.promise);
    const container = await mount();
    await open(container);
    await click(button(container, 'Cancel'));
    await open(container);
    typeClient(container, 'reopened-draft');
    await act(async () => old.resolve({ override: { ...stored, clientId: 'retired-client' } }));
    expect(clientId(container).value).toBe('reopened-draft');
  });

  it('requires a successful retry after a config read error', async () => {
    api.getConfig.mockRejectedValueOnce(new Error('config offline'));
    const container = await mount();
    await open(container);
    expect(button(container, 'Save').disabled).toBe(true);
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Failed to load OAuth config'
    );
    await click(button(container, 'Retry'));
    expect(clientId(container).value).toBe('stored-client');
    expect(button(container, 'Save').disabled).toBe(false);
  });

  it('does not close another provider draft when an old Clear finishes', async () => {
    const old = deferred<object>();
    api.clearConfig.mockReturnValueOnce(old.promise);
    const container = await mount();
    await open(container);
    await click(button(container, 'Clear override'));
    await click(button(container, 'Cancel'));
    await open(container, 'fixture-b');
    typeClient(container, 'draft-b');
    await act(async () => old.resolve({}));
    expect(container.textContent).toContain('OAuth app config — fixture-b');
    expect(clientId(container).value).toBe('draft-b');
  });

  it('preserves edits made while a config save is pending', async () => {
    const pending = deferred<object>();
    api.setConfig.mockReturnValueOnce(pending.promise);
    const container = await mount();
    await open(container);
    typeClient(container, 'submitted');
    await click(button(container, 'Save'));
    typeClient(container, 'newer-draft');
    await act(async () => pending.resolve({}));
    expect(clientId(container)).not.toBeNull();
    expect(clientId(container).value).toBe('newer-draft');
    expect(button(container, 'Save').disabled).toBe(false);
    await click(button(container, 'Save'));
    expect(api.setConfig.mock.calls[1]![1].clientId).toBe('newer-draft');
  });

  it('keeps a new provider saving state when an old Clear finishes', async () => {
    const old = deferred<object>();
    const current = deferred<object>();
    api.clearConfig.mockReturnValueOnce(old.promise);
    api.setConfig.mockReturnValueOnce(current.promise);
    const container = await mount();
    await open(container);
    await click(button(container, 'Clear override'));
    await click(button(container, 'Cancel'));
    await open(container, 'fixture-b');
    await click(button(container, 'Save'));
    await act(async () => old.resolve({}));
    expect(container.textContent).toContain('OAuth app config — fixture-b');
    expect(button(container, 'Saving...').disabled).toBe(true);
    await act(async () => current.resolve({}));
    expect(clientId(container)).toBeNull();
  });

  it('keeps a replacement draft visible during a background entries refresh', async () => {
    const old = deferred<object>();
    const refresh = deferred<object>();
    api.clearConfig.mockReturnValueOnce(old.promise);
    api.listProviders
      .mockResolvedValueOnce({ providers: entries })
      .mockReturnValueOnce(refresh.promise);
    const container = await mount();
    await open(container);
    await click(button(container, 'Clear override'));
    await click(button(container, 'Cancel'));
    await open(container, 'fixture-b');
    typeClient(container, 'visible-draft');
    await act(async () => old.resolve({}));
    expect(clientId(container)?.value).toBe('visible-draft');
    await act(async () => refresh.resolve({ providers: entries }));
    expect(clientId(container).value).toBe('visible-draft');
  });

  it('keeps the active device code cancellable during list refresh', async () => {
    const refresh = deferred<object>();
    api.listProviders
      .mockResolvedValueOnce({ providers: entries })
      .mockReturnValueOnce(refresh.promise);
    const container = await mount();
    await click(rowButton(container, 'fixture-a', 'Sign in'));
    await click(button(container, 'Refresh provider list'));
    expect(container.textContent).toContain('CODE-fixture-a');
    await click(button(container, 'Cancel'));
    await act(async () => refresh.resolve({ providers: entries }));
    expect(container.textContent).not.toContain('CODE-fixture-a');
  });

  it('ignores a retired StrictMode entries response', async () => {
    const old = deferred<object>();
    api.listProviders
      .mockReturnValueOnce(old.promise)
      .mockResolvedValueOnce({ providers: entries });
    const container = render(
      <StrictMode>
        <ProviderAuthPanel />
      </StrictMode>
    );
    await settle();
    expect(container.querySelectorAll('li')).toHaveLength(2);
    await act(async () => old.resolve({ providers: [entries[0]!] }));
    expect(container.querySelectorAll('li')).toHaveLength(2);
  });
});
