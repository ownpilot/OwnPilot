// @vitest-environment happy-dom

/**
 * CliToolsSettingsPage smoke test + regressions.
 *
 * Mounts on the Settings tab, fires its data call, renders populated and empty
 * states, survives a failing load. Regression (F1040): under the real
 * ToastProvider the tool list must not be refetched whenever a toast is shown
 * or dismissed (the load used to depend on the per-render useToast() object).
 */

import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import { ToastProvider, useToast } from '../components/ToastProvider';
import type { CliToolStatus } from '../api/endpoints/cli-tools';
import { CliToolsSettingsPage } from './CliToolsSettingsPage';

const mockList = vi.fn();
const mockSetPolicy = vi.fn();

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    cliToolsApi: {
      ...actual.cliToolsApi,
      list: (...a: unknown[]) => mockList(...a),
      setPolicy: (...a: unknown[]) => mockSetPolicy(...a),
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

// ─── Fixtures (GET /cli-tools returns a bare array) ─────────────────────────

function tools(): CliToolStatus[] {
  return [
    {
      name: 'eslint',
      displayName: 'ESLint',
      category: 'linter',
      riskLevel: 'low',
      installed: true,
      version: '9.0.0',
      npxAvailable: true,
      policy: 'allowed',
      source: 'catalog',
    },
    {
      name: 'custom:deploy',
      displayName: 'Deploy',
      category: 'utility',
      riskLevel: 'high',
      installed: false,
      npxAvailable: false,
      policy: 'prompt',
      source: 'custom',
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
    <MemoryRouter initialEntries={['/?tab=settings']}>
      <ToastProvider>
        <ToastHandle />
        <CliToolsSettingsPage />
      </ToastProvider>
    </MemoryRouter>
  );
}

afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('CliToolsSettingsPage', () => {
  it('mounts, loads the tools and renders them grouped by category', async () => {
    mockList.mockReset().mockResolvedValue(tools());
    const c = mount();
    await flushAsyncUpdates();
    expect(mockList).toHaveBeenCalledTimes(1);
    expect(hasText(c, 'ESLint')).toBe(true);
    expect(hasText(c, 'Linters')).toBe(true);
    expect(hasText(c, 'Deploy')).toBe(true);
    expect(hasText(c, 'custom')).toBe(true);
  });

  it('renders the empty state when no tools are known', async () => {
    mockList.mockReset().mockResolvedValue([]);
    const c = mount();
    await flushAsyncUpdates();
    expect(hasText(c, 'No tools match your filters')).toBe(true);
  });

  it('survives a failing load with an error toast', async () => {
    mockList.mockReset().mockRejectedValue(new Error('500'));
    const c = mount();
    await flushAsyncUpdates();
    expect(hasText(document.body, 'Failed to load CLI tools')).toBe(true);
    expect(hasText(c, 'No tools match your filters')).toBe(true);
  });

  it('updates a tool policy', async () => {
    mockList.mockReset().mockResolvedValue(tools());
    mockSetPolicy.mockReset().mockResolvedValue({ toolName: 'eslint', policy: 'blocked' });
    const c = mount();
    await flushAsyncUpdates();
    const select = c.querySelector<HTMLSelectElement>('tbody select')!;
    await act(async () => {
      select.value = 'blocked';
      select.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flushAsyncUpdates();
    expect(mockSetPolicy).toHaveBeenCalledWith('eslint', 'blocked');
    expect(c.querySelector<HTMLSelectElement>('tbody select')!.value).toBe('blocked');
  });

  describe('toast context changes (F1040)', () => {
    it('an unrelated toast shown and dismissed does not refetch the list', async () => {
      mockList.mockReset().mockResolvedValue(tools());
      mount();
      await flushAsyncUpdates();
      act(() => toastApi!.info('Background notification'));
      await flushAsyncUpdates();
      for (const b of Array.from(
        document.querySelectorAll<HTMLButtonElement>('button[aria-label="Dismiss"]')
      )) {
        act(() => b.click());
      }
      await flushAsyncUpdates();
      expect(mockList).toHaveBeenCalledTimes(1);
    });

    it('a failed load is not re-fired by its own error toast', async () => {
      mockList.mockReset().mockRejectedValue(new Error('500'));
      mount();
      await flushAsyncUpdates();
      await flushAsyncUpdates();
      expect(mockList).toHaveBeenCalledTimes(1);
    });
  });
});
