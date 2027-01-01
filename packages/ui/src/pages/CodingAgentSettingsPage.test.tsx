// @vitest-environment happy-dom

/**
 * CodingAgentSettingsPage smoke test + regressions.
 *
 * Mounts, fires its status call, renders provider cards and the empty state,
 * survives a failing load. Regressions: the Security tab must not offer to save
 * an allowed-directories list it failed to load (it showed "No restrictions" and
 * Save overwrote the server allowlist) (F1041); the Skills tab must not reload —
 * and drop a half-typed Add form — on every page re-render, e.g. any toast (F1044).
 */

import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import { ToastProvider, useToast } from '../components/ToastProvider';
import type { CodingAgentStatus } from '../api/endpoints/coding-agents';
import { CodingAgentSettingsPage } from './CodingAgentSettingsPage';

const mockAddAcp = vi.fn();
const mockStatus = vi.fn();
const mockListSkills = vi.fn();
const mockGetDirs = vi.fn();
const mockSetDirs = vi.fn();

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    codingAgentsApi: {
      ...actual.codingAgentsApi,
      addAcp: (...a: unknown[]) => mockAddAcp(...a),
      status: (...a: unknown[]) => mockStatus(...a),
      listSkillAttachments: (...a: unknown[]) => mockListSkills(...a),
    },
    settingsApi: {
      ...actual.settingsApi,
      getAllowedDirs: (...a: unknown[]) => mockGetDirs(...a),
      setAllowedDirs: (...a: unknown[]) => mockSetDirs(...a),
    },
  };
});

vi.mock('../hooks/useSkipHome', () => ({
  useSkipHome: () => ({ skipHome: false, onSkipHomeChange: () => {} }),
}));

vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

// ─── Fixtures (GET /coding-agents/status returns a bare array) ──────────────

function statuses(): CodingAgentStatus[] {
  return [
    {
      provider: 'claude-code',
      displayName: 'Claude Code',
      installed: true,
      configured: false,
      version: '2.0.0',
      ptyAvailable: true,
    },
    {
      provider: 'codex',
      displayName: 'Codex',
      installed: false,
      configured: false,
      ptyAvailable: true,
    },
  ];
}

let toastApi: ReturnType<typeof useToast> | null = null;
function ToastHandle() {
  toastApi = useToast();
  return null;
}

function mount() {
  return render(
    <MemoryRouter>
      <ToastProvider>
        <ToastHandle />
        <CodingAgentSettingsPage />
      </ToastProvider>
    </MemoryRouter>
  );
}
const tabOrButton = (c: HTMLElement, text: string) =>
  Array.from(c.querySelectorAll('button')).find((b) => b.textContent?.trim() === text);
function typeInto(input: HTMLInputElement, value: string) {
  const setter = Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!;
  act(() => {
    setter.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('CodingAgentSettingsPage', () => {
  it('mounts, loads provider status and renders the provider cards', async () => {
    mockStatus.mockReset().mockResolvedValue(statuses());
    const c = mount();
    await flushAsyncUpdates();
    expect(mockStatus).toHaveBeenCalledTimes(1);
    expect(c.querySelector('header p')?.textContent).toBe('1 of 2 providers installed');
    act(() => tabOrButton(c, 'Providers')!.click());
    expect(hasText(c, 'Claude Code')).toBe(true);
    expect(hasText(c, 'Not Installed')).toBe(true);
  });

  it('registers an ACP command with one argument per line and refreshes the list', async () => {
    mockStatus.mockReset().mockResolvedValue([]);
    mockAddAcp.mockResolvedValue({});
    const c = mount();
    await flushAsyncUpdates();
    const form = c.querySelector('details form') as HTMLFormElement;
    form.querySelector<HTMLInputElement>('[name="name"]')!.value = 'my-agent';
    form.querySelector<HTMLInputElement>('[name="binary"]')!.value = 'agent';
    form.querySelector<HTMLTextAreaElement>('textarea')!.value = 'serve\n--stdio\nfile with spaces';
    act(() => {
      form.dispatchEvent(new Event('submit', { bubbles: true, cancelable: true }));
    });
    await flushAsyncUpdates();
    expect(mockAddAcp).toHaveBeenCalledWith('my-agent', 'agent', [
      'serve',
      '--stdio',
      'file with spaces',
    ]);
    expect(mockStatus).toHaveBeenCalledTimes(2);
  });

  it('renders the empty provider state', async () => {
    mockStatus.mockReset().mockResolvedValue([]);
    const c = mount();
    await flushAsyncUpdates();
    act(() => tabOrButton(c, 'Providers')!.click());
    expect(hasText(c, 'No providers found')).toBe(true);
  });

  it('survives a failing status load with an error toast', async () => {
    mockStatus.mockReset().mockRejectedValue(new Error('status down'));
    const c = mount();
    await flushAsyncUpdates();
    expect(hasText(document.body, 'status down')).toBe(true);
    expect(c.querySelector('header p')?.textContent).toBe('0 of 0 providers installed');
  });

  describe('Security tab load failure (F1041)', () => {
    it('shows an error with Retry instead of "No restrictions" and offers no Save', async () => {
      mockStatus.mockReset().mockResolvedValue(statuses());
      mockGetDirs.mockReset().mockRejectedValue(new Error('Internal error'));
      mockSetDirs.mockReset();
      const c = mount();
      await flushAsyncUpdates();
      act(() => tabOrButton(c, 'Security')!.click());
      await flushAsyncUpdates();
      expect(hasText(c, 'No restrictions')).toBe(false);
      expect(hasText(c, 'Could not load allowed directories')).toBe(true);
      expect(c.querySelector('input[placeholder*="Projects"]')).toBeNull();
      expect(tabOrButton(c, 'Save')).toBeUndefined();
      expect(mockSetDirs).not.toHaveBeenCalled();
    });

    it('Retry loads the list and Save then sends it in full', async () => {
      mockStatus.mockReset().mockResolvedValue(statuses());
      mockGetDirs
        .mockReset()
        .mockRejectedValueOnce(new Error('down'))
        .mockResolvedValue({ dirs: ['/srv/a', '/srv/b'], defaultDirs: ['/work'] });
      mockSetDirs.mockReset().mockImplementation(async (dirs: string[]) => ({ dirs }));
      const c = mount();
      await flushAsyncUpdates();
      act(() => tabOrButton(c, 'Security')!.click());
      await flushAsyncUpdates();
      await act(async () => tabOrButton(c, 'Retry')!.click());
      await flushAsyncUpdates();
      const input = c.querySelector<HTMLInputElement>('input[placeholder*="Projects"]')!;
      typeInto(input, '/srv/c');
      act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
      await act(async () => tabOrButton(c, 'Save')!.click());
      await flushAsyncUpdates();
      expect(mockSetDirs).toHaveBeenCalledWith(['/srv/a', '/srv/b', '/srv/c']);
    });
  });

  it.each([
    [['/work'], 'agents can only be started in /work.'],
    [[], 'No restrictions'],
  ])('an empty directory list says what then holds (%j)', async (defaultDirs, text) => {
    mockStatus.mockReset().mockResolvedValue(statuses());
    mockGetDirs.mockReset().mockResolvedValue({ dirs: [], defaultDirs });
    mockSetDirs.mockReset().mockResolvedValue({ dirs: [] });
    const c = mount();
    await flushAsyncUpdates();
    act(() => tabOrButton(c, 'Security')!.click());
    await flushAsyncUpdates();
    expect(c.textContent).toContain(text);
    await act(async () => tabOrButton(c, 'Save')!.click());
    expect(mockSetDirs).toHaveBeenCalledWith([]);
  });

  describe('Skills tab re-render stability (F1044)', () => {
    it('an unrelated toast neither reloads skills nor drops the half-typed form', async () => {
      mockStatus.mockReset().mockResolvedValue(statuses());
      mockListSkills.mockReset().mockResolvedValue([]);
      const c = mount();
      await flushAsyncUpdates();
      act(() => tabOrButton(c, 'Skills')!.click());
      await flushAsyncUpdates();
      expect(mockListSkills).toHaveBeenCalledTimes(2);
      act(() => tabOrButton(c, 'Add')!.click());
      typeInto(c.querySelector<HTMLInputElement>('input[placeholder^="Label"]')!, 'Draft');
      act(() => toastApi!.info('Background notification'));
      await flushAsyncUpdates();
      expect(mockListSkills).toHaveBeenCalledTimes(2);
      expect(c.querySelector<HTMLInputElement>('input[placeholder^="Label"]')?.value).toBe('Draft');
    });
  });
});
