// @vitest-environment happy-dom
import { act, StrictMode } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, render } from '../test-harness';
import { ApiError } from '../api/client';
import { ProvidersTab } from './ProvidersTab';

const api = vi.hoisted(() => ({
  list: vi.fn(),
  getConfig: vi.fn(),
  updateConfig: vi.fn(),
  toggle: vi.fn(),
  resetConfig: vi.fn(),
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
const confirm = vi.hoisted(() => vi.fn());
vi.mock('../api', () => ({ providersApi: api }));
vi.mock('./ToastProvider', () => ({ useToast: () => toast }));
vi.mock('./ConfirmDialog', () => ({ useDialog: () => ({ confirm }) }));

const providers = [
  { id: 'openai', name: 'OpenAI', type: 'openai', baseUrl: 'https://first.example/v1' },
  { id: 'anthropic', name: 'Anthropic', type: 'anthropic', baseUrl: 'https://second.example/v1' },
].map((provider) => ({
  ...provider,
  isEnabled: true,
  isConfigured: true,
  hasOverride: true,
  modelCount: 2,
  features: { vision: true, toolUse: true, streaming: true, jsonMode: true, systemMessage: true },
}));
const config = (id: string) => ({
  userOverride: {
    baseUrl: `${id}-endpoint`,
    providerType: id,
    notes: `${id} notes`,
    isEnabled: true,
    billingType: 'pay-per-use',
  },
  baseConfig: {},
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
function button(container: HTMLElement, text: string) {
  const result = [...container.querySelectorAll<HTMLButtonElement>('button')].find(
    (candidate) => candidate.textContent?.trim() === text
  );
  expect(result, text).toBeDefined();
  return result!;
}
async function click(element: HTMLElement) {
  act(() => element.click());
  await flushAsyncUpdates();
}
function editButton(container: HTMLElement, name: string) {
  const heading = [...container.querySelectorAll('h4')].find((item) => item.textContent === name);
  expect(heading, name).toBeDefined();
  return heading!
    .closest('.rounded-lg.border')!
    .querySelector<HTMLButtonElement>('button[title="Edit provider settings"]')!;
}
const notes = (container: HTMLElement) => container.querySelector<HTMLTextAreaElement>('textarea')!;
function typeNotes(container: HTMLElement, text: string) {
  act(() => {
    const field = notes(container);
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(field, text);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}
async function mount() {
  const container = render(<ProvidersTab />);
  await flushAsyncUpdates();
  return container;
}
beforeEach(() => {
  vi.resetAllMocks();
  api.list.mockResolvedValue({ providers, total: providers.length });
  api.getConfig.mockImplementation(async (id: string) => config(id));
  api.updateConfig.mockResolvedValue({});
  api.resetConfig.mockResolvedValue({});
  api.toggle.mockResolvedValue({});
  confirm.mockResolvedValue(true);
});
afterEach(cleanup);

describe('provider activation ownership', () => {
  let stored = providers.map((provider) => ({ ...provider }));
  const commit = (id: string, enabled: boolean) => {
    stored = stored.map((provider) =>
      provider.id === id ? { ...provider, isEnabled: enabled } : provider
    );
  };
  const toggle = (container: HTMLElement, name: string) => {
    const heading = [...container.querySelectorAll('h4')].find(
      (item) => item.textContent === name
    )!;
    return heading
      .closest('.rounded-lg.border')!
      .querySelector<HTMLButtonElement>('button[title*="Click to"]')!;
  };
  const gateToggle = () => {
    const gate = deferred<object>();
    api.toggle.mockImplementationOnce(async (id: string, enabled: boolean) => {
      await gate.promise;
      commit(id, enabled);
      return {};
    });
    return gate;
  };
  beforeEach(() => {
    stored = providers.map((provider) => ({ ...provider }));
    api.list.mockImplementation(async () => ({
      providers: stored.map((provider) => ({ ...provider })),
    }));
    api.toggle.mockImplementation(async (id: string, enabled: boolean) => {
      commit(id, enabled);
      return {};
    });
  });

  it('says why the server refused an address', async () => {
    api.getConfig.mockResolvedValue(config('openai'));
    api.updateConfig.mockRejectedValueOnce(
      new ApiError(400, 'INVALID_INPUT', 'The base URL is a private address.')
    );
    const container = render(<ProvidersTab />);
    await flushAsyncUpdates();
    await click(editButton(container, 'OpenAI'));
    await click(button(container, 'Save Changes'));
    expect(toast.error).toHaveBeenCalledWith(
      'Failed to save provider config: The base URL is a private address.'
    );
  });

  it('sends null for a cleared subscription cost, so that the server clears it', async () => {
    api.getConfig.mockResolvedValue({
      userOverride: {
        billingType: 'subscription',
        subscriptionCostUsd: 20,
        subscriptionPlan: 'Pro',
      },
      baseConfig: {},
    });
    api.updateConfig.mockResolvedValue({});
    const container = render(<ProvidersTab />);
    await flushAsyncUpdates();
    await click(editButton(container, 'OpenAI'));
    const cost = container.querySelector<HTMLInputElement>('input[type="number"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(cost, '');
      cost.dispatchEvent(new Event('input', { bubbles: true }));
    });
    await click(button(container, 'Save Changes'));
    expect(api.updateConfig).toHaveBeenCalledWith(
      'openai',
      expect.objectContaining({ subscriptionCostUsd: null, subscriptionPlan: 'Pro' })
    );
  });

  it('keeps ordinary disable and enable requests working', async () => {
    const container = await mount();
    await click(toggle(container, 'OpenAI'));
    expect(toggle(container, 'OpenAI').title).toContain('Disabled');
    await click(toggle(container, 'OpenAI'));
    expect(toggle(container, 'OpenAI').title).toContain('Enabled');
    expect(api.toggle.mock.calls).toEqual([
      ['openai', false],
      ['openai', true],
    ]);
  });

  it('sends one request while the same provider activation is pending', async () => {
    const gate = gateToggle();
    const container = await mount();
    await click(toggle(container, 'OpenAI'));
    await click(toggle(container, 'OpenAI'));
    expect(api.toggle).toHaveBeenCalledTimes(1);
    expect(toggle(container, 'OpenAI').disabled).toBe(true);
    await act(async () => gate.resolve({}));
    expect(toggle(container, 'OpenAI').title).toContain('Disabled');
    expect(toggle(container, 'OpenAI').disabled).toBe(false);
  });

  it('keeps other providers independent while a toggle is pending', async () => {
    const gate = gateToggle();
    const container = await mount();
    await click(toggle(container, 'OpenAI'));
    expect(toggle(container, 'Anthropic').disabled).toBe(false);
    await click(toggle(container, 'Anthropic'));
    expect(toggle(container, 'Anthropic').title).toContain('Disabled');
    expect(toggle(container, 'OpenAI').disabled).toBe(true);
    await act(async () => gate.resolve({}));
    expect(toggle(container, 'OpenAI').disabled).toBe(false);
  });

  it('does not activate a provider while its save is pending', async () => {
    const gate = deferred<object>();
    api.updateConfig.mockReturnValueOnce(gate.promise);
    const container = await mount();
    await click(editButton(container, 'OpenAI'));
    await click(button(container, 'Save Changes'));
    await click(button(container, 'Cancel'));
    await click(toggle(container, 'OpenAI'));
    expect(api.toggle).not.toHaveBeenCalled();
    expect(toggle(container, 'OpenAI').disabled).toBe(true);
    await act(async () => gate.resolve({}));
  });

  it('does not load settings from the middle of a pending activation', async () => {
    const gate = gateToggle();
    const container = await mount();
    await click(toggle(container, 'OpenAI'));
    await click(editButton(container, 'OpenAI'));
    expect(api.getConfig).not.toHaveBeenCalled();
    expect(editButton(container, 'OpenAI').disabled).toBe(true);
    await act(async () => gate.resolve({}));
    await click(editButton(container, 'OpenAI'));
    expect(api.getConfig).toHaveBeenCalledTimes(1);
  });

  it('discards a settings read superseded by activation before allowing a fresh edit', async () => {
    const old = deferred<ReturnType<typeof config>>();
    api.getConfig.mockReturnValueOnce(old.promise).mockImplementation(async (id: string) => ({
      ...config(id),
      userOverride: {
        ...config(id).userOverride,
        isEnabled: stored.find((provider) => provider.id === id)!.isEnabled,
      },
    }));
    const container = await mount();
    await click(editButton(container, 'OpenAI'));
    await click(toggle(container, 'OpenAI'));
    await act(async () => old.resolve(config('openai')));
    expect(container.textContent).not.toContain('Edit Provider:');
    await click(editButton(container, 'OpenAI'));
    typeNotes(container, 'Keep this provider disabled');
    await click(button(container, 'Save Changes'));
    expect(api.updateConfig).toHaveBeenCalledWith(
      'openai',
      expect.objectContaining({ isEnabled: false })
    );
  });

  it('keeps a committed activation when an older list refresh arrives later', async () => {
    const refresh = deferred<{ providers: typeof providers }>();
    api.list.mockResolvedValueOnce({ providers }).mockReturnValueOnce(refresh.promise);
    const container = await mount();
    await click(editButton(container, 'OpenAI'));
    await click(button(container, 'Save Changes'));
    await click(button(container, 'Cancel'));
    await click(toggle(container, 'Anthropic'));
    expect(toggle(container, 'Anthropic').title).toContain('Disabled');
    await act(async () => refresh.resolve({ providers }));
    expect(toggle(container, 'Anthropic').title).toContain('Disabled');
  });

  it('releases a failed activation so it can be retried', async () => {
    api.toggle.mockRejectedValueOnce(new Error('offline'));
    const container = await mount();
    await click(toggle(container, 'OpenAI'));
    expect(toggle(container, 'OpenAI').disabled).toBe(false);
    expect(toggle(container, 'OpenAI').title).toContain('Enabled');
    expect(toast.error).toHaveBeenCalledWith('Failed to toggle provider');
    await click(toggle(container, 'OpenAI'));
    expect(toggle(container, 'OpenAI').title).toContain('Disabled');
  });
});

describe('provider editor request ownership', () => {
  it('opens the current provider configuration', async () => {
    const container = await mount();
    await click(editButton(container, 'Anthropic'));
    expect(container.textContent).toContain('Edit Provider: Anthropic');
    expect(notes(container).value).toBe('anthropic notes');
  });

  it('keeps the most recently selected provider when an older load finishes last', async () => {
    const old = deferred<ReturnType<typeof config>>();
    api.getConfig.mockImplementation((id: string) =>
      id === 'openai' ? old.promise : Promise.resolve(config(id))
    );
    const container = await mount();
    await click(editButton(container, 'OpenAI'));
    await click(editButton(container, 'Anthropic'));
    await act(async () => old.resolve(config('openai')));
    expect(container.textContent).toContain('Edit Provider: Anthropic');
    expect(notes(container).value).toBe('anthropic notes');
    await click(button(container, 'Save Changes'));
    expect(api.updateConfig).toHaveBeenCalledWith(
      'anthropic',
      expect.objectContaining({ notes: 'anthropic notes' })
    );
  });

  it('does not reopen a closed editor when an older configuration finishes', async () => {
    const old = deferred<ReturnType<typeof config>>();
    api.getConfig.mockImplementation((id: string) =>
      id === 'openai' ? old.promise : Promise.resolve(config(id))
    );
    const container = await mount();
    await click(editButton(container, 'OpenAI'));
    await click(editButton(container, 'Anthropic'));
    await click(button(container, 'Cancel'));
    await act(async () => old.resolve(config('openai')));
    expect(container.textContent).not.toContain('Edit Provider:');
  });

  it('ignores a superseded configuration error', async () => {
    const old = deferred<ReturnType<typeof config>>();
    api.getConfig.mockImplementation((id: string) =>
      id === 'openai' ? old.promise : Promise.resolve(config(id))
    );
    const container = await mount();
    await click(editButton(container, 'OpenAI'));
    await click(editButton(container, 'Anthropic'));
    await act(async () => old.reject(new Error('old request failed')));
    expect(toast.error).not.toHaveBeenCalled();
    expect(notes(container).value).toBe('anthropic notes');
  });

  it('reports a current configuration error and permits a retry', async () => {
    api.getConfig.mockRejectedValueOnce(new Error('offline'));
    const container = await mount();
    await click(editButton(container, 'OpenAI'));
    expect(toast.error).toHaveBeenCalledWith('Failed to load provider config');
    await click(editButton(container, 'OpenAI'));
    expect(notes(container).value).toBe('openai notes');
  });
});

describe('provider mutation editor ownership', () => {
  it('closes the current editor after a successful save', async () => {
    const container = await mount();
    await click(editButton(container, 'OpenAI'));
    typeNotes(container, 'Current draft');
    await click(button(container, 'Save Changes'));
    expect(api.updateConfig).toHaveBeenCalledWith(
      'openai',
      expect.objectContaining({ notes: 'Current draft' })
    );
    expect(container.textContent).not.toContain('Edit Provider:');
    expect(toast.success).toHaveBeenCalledWith('Provider config saved');
  });

  it('resets the current provider after confirmation', async () => {
    const container = await mount();
    await click(editButton(container, 'OpenAI'));
    await click(button(container, 'Reset to Default'));
    expect(api.resetConfig).toHaveBeenCalledWith('openai');
    expect(container.textContent).not.toContain('Edit Provider:');
    expect(toast.success).toHaveBeenCalledWith('Provider reset to default');
  });

  it('retains the form when reset confirmation is declined', async () => {
    confirm.mockResolvedValueOnce(false);
    const container = await mount();
    await click(editButton(container, 'OpenAI'));
    await click(button(container, 'Reset to Default'));
    expect(api.resetConfig).not.toHaveBeenCalled();
    expect(notes(container).value).toBe('openai notes');
    expect(button(container, 'Save Changes').disabled).toBe(false);
  });

  it('does not close a replacement editor when an older save completes', async () => {
    const old = deferred<object>();
    api.updateConfig.mockReturnValueOnce(old.promise);
    const container = await mount();
    await click(editButton(container, 'OpenAI'));
    await click(button(container, 'Save Changes'));
    await click(button(container, 'Cancel'));
    await click(editButton(container, 'Anthropic'));
    typeNotes(container, 'Unsaved Anthropic draft');
    await act(async () => old.resolve({}));
    expect(container.textContent).toContain('Edit Provider: Anthropic');
    expect(notes(container).value).toBe('Unsaved Anthropic draft');
  });

  it('does not close a new session for the same provider after an older save', async () => {
    const old = deferred<object>();
    api.updateConfig.mockReturnValueOnce(old.promise);
    const container = await mount();
    await click(editButton(container, 'OpenAI'));
    await click(button(container, 'Save Changes'));
    await click(button(container, 'Cancel'));
    await click(editButton(container, 'OpenAI'));
    typeNotes(container, 'Reopened draft');
    await act(async () => old.resolve({}));
    expect(container.textContent).toContain('Edit Provider: OpenAI');
    expect(notes(container).value).toBe('Reopened draft');
  });

  it('allows a new session to save and keeps its saving state when an older save finishes', async () => {
    const old = deferred<object>();
    const current = deferred<object>();
    api.updateConfig.mockReturnValueOnce(old.promise).mockReturnValueOnce(current.promise);
    const container = await mount();
    await click(editButton(container, 'OpenAI'));
    await click(button(container, 'Save Changes'));
    await click(button(container, 'Cancel'));
    await click(editButton(container, 'Anthropic'));
    const currentSave = button(container, 'Save Changes');
    expect(currentSave.disabled).toBe(false);
    await click(currentSave);
    await act(async () => old.resolve({}));
    expect(button(container, 'Saving...').disabled).toBe(true);
    expect(container.textContent).toContain('Edit Provider: Anthropic');
    await act(async () => current.resolve({}));
    expect(container.textContent).not.toContain('Edit Provider:');
  });

  it('does not close a replacement editor when an older reset completes', async () => {
    const old = deferred<object>();
    api.resetConfig.mockReturnValueOnce(old.promise);
    const container = await mount();
    await click(editButton(container, 'OpenAI'));
    await click(button(container, 'Reset to Default'));
    await click(button(container, 'Cancel'));
    await click(editButton(container, 'Anthropic'));
    typeNotes(container, 'Draft after old reset');
    await act(async () => old.resolve({}));
    expect(container.textContent).toContain('Edit Provider: Anthropic');
    expect(notes(container).value).toBe('Draft after old reset');
  });

  it('keeps the current failed-save draft available for retry', async () => {
    api.updateConfig.mockRejectedValueOnce(new Error('offline'));
    const container = await mount();
    await click(editButton(container, 'OpenAI'));
    typeNotes(container, 'Retry draft');
    await click(button(container, 'Save Changes'));
    expect(notes(container).value).toBe('Retry draft');
    expect(toast.error).toHaveBeenCalledWith('Failed to save provider config');
    expect(button(container, 'Save Changes').disabled).toBe(false);
    await click(button(container, 'Save Changes'));
    expect(container.textContent).not.toContain('Edit Provider:');
  });

  it('keeps edits made after a save started available for the next save', async () => {
    const pending = deferred<object>();
    api.updateConfig.mockReturnValueOnce(pending.promise);
    const container = await mount();
    await click(editButton(container, 'OpenAI'));
    typeNotes(container, 'Submitted draft');
    await click(button(container, 'Save Changes'));
    typeNotes(container, 'Newer unsaved draft');
    await act(async () => pending.resolve({}));
    expect(container.textContent).toContain('Edit Provider: OpenAI');
    expect(notes(container).value).toBe('Newer unsaved draft');
    expect(api.updateConfig.mock.calls[0]![1].notes).toBe('Submitted draft');
    await click(button(container, 'Save Changes'));
    expect(api.updateConfig.mock.calls[1]![1].notes).toBe('Newer unsaved draft');
    expect(container.textContent).not.toContain('Edit Provider:');
  });

  it.each(['save', 'reset'])(
    'prevents a conflicting mutation while %s is pending',
    async (operation) => {
      const pending = deferred<object>();
      (operation === 'save' ? api.updateConfig : api.resetConfig).mockReturnValueOnce(
        pending.promise
      );
      const container = await mount();
      await click(editButton(container, 'OpenAI'));
      await click(button(container, operation === 'save' ? 'Save Changes' : 'Reset to Default'));
      const conflict =
        operation === 'save'
          ? button(container, 'Reset to Default')
          : [...container.querySelectorAll<HTMLButtonElement>('button')].find((item) =>
              /Save Changes|Saving/.test(item.textContent ?? '')
            )!;
      await click(conflict);
      expect(operation === 'save' ? api.resetConfig : api.updateConfig).not.toHaveBeenCalled();
      expect(conflict.disabled).toBe(true);
      await act(async () => pending.resolve({}));
    }
  );
});

describe('provider list refresh continuity', () => {
  it('reports an initial load failure and loads on retry', async () => {
    api.list.mockRejectedValueOnce(new Error('offline'));
    const container = await mount();
    expect(container.textContent).toContain('Failed to load providers');
    await click(button(container, 'Try Again'));
    expect(container.textContent).toContain('Configured Providers (2)');
  });

  it('retains loaded cards with a visible retry after a background refresh fails', async () => {
    api.list
      .mockResolvedValueOnce({ providers })
      .mockRejectedValueOnce(new Error('refresh offline'));
    const container = await mount();
    await click(editButton(container, 'OpenAI'));
    await click(button(container, 'Save Changes'));
    expect(container.textContent).toContain('Configured Providers (2)');
    expect(container.querySelector('[role="alert"]')?.textContent).toContain(
      'Failed to load providers'
    );
    await click(button(container, 'Try Again'));
    expect(container.querySelector('[role="alert"]')).toBeNull();
    expect(container.textContent).toContain('Configured Providers (2)');
  });

  it("keeps a replacement draft visible during another operation's background refresh", async () => {
    const save = deferred<object>();
    const refresh = deferred<{ providers: typeof providers }>();
    api.updateConfig.mockReturnValueOnce(save.promise);
    api.list.mockResolvedValueOnce({ providers }).mockReturnValueOnce(refresh.promise);
    const container = await mount();
    await click(editButton(container, 'OpenAI'));
    await click(button(container, 'Save Changes'));
    await click(button(container, 'Cancel'));
    await click(editButton(container, 'Anthropic'));
    typeNotes(container, 'Visible pending draft');
    await act(async () => save.resolve({}));
    expect(container.textContent).toContain('Edit Provider: Anthropic');
    expect(notes(container).value).toBe('Visible pending draft');
    await act(async () => refresh.resolve({ providers }));
    expect(notes(container).value).toBe('Visible pending draft');
  });
});

describe('provider list request ownership', () => {
  it('loads the current provider list', async () => {
    const container = await mount();
    expect(container.textContent).toContain('Configured Providers (2)');
    expect(container.textContent).toContain('Anthropic');
  });

  it('ignores an older mount response that arrives after the StrictMode replacement', async () => {
    const old = deferred<{ providers: typeof providers }>();
    api.list.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ providers });
    const container = render(
      <StrictMode>
        <ProvidersTab />
      </StrictMode>
    );
    await flushAsyncUpdates();
    expect(api.list).toHaveBeenCalledTimes(2);
    expect(container.textContent).toContain('Configured Providers (2)');
    await act(async () => old.resolve({ providers: [providers[0]!] }));
    expect(container.textContent).toContain('Configured Providers (2)');
    expect(container.textContent).toContain('Anthropic');
  });

  it('ignores an older mount error after the current list has loaded', async () => {
    const old = deferred<{ providers: typeof providers }>();
    api.list.mockReturnValueOnce(old.promise).mockResolvedValueOnce({ providers });
    const container = render(
      <StrictMode>
        <ProvidersTab />
      </StrictMode>
    );
    await flushAsyncUpdates();
    await act(async () => old.reject(new Error('cancelled mount request')));
    expect(container.textContent).not.toContain('Failed to load providers');
    expect(container.textContent).toContain('Configured Providers (2)');
  });
});
