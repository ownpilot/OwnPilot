// @vitest-environment happy-dom

/**
 * ToolGroupsPage smoke test + regressions.
 *
 * Mounts on the Groups tab, fires its data call, renders populated and empty
 * states, survives a failing load. Regression (F1040): the load must not re-run
 * when the toast context changes — rendered under the real ToastProvider, any
 * toast shown or dismissed used to refetch and silently discard unsaved toggles.
 */

import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import { ToastProvider, useToast } from '../components/ToastProvider';
import type { ToolGroupInfo } from '../api';
import { ToolGroupsPage } from './ToolGroupsPage';

const mockGetToolGroups = vi.fn();
const mockSaveToolGroups = vi.fn();

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    settingsApi: {
      ...actual.settingsApi,
      getToolGroups: (...a: unknown[]) => mockGetToolGroups(...a),
      saveToolGroups: (...a: unknown[]) => mockSaveToolGroups(...a),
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

// ─── Fixtures (GET /settings/tool-groups shape) ─────────────────────────────

function groups(): { groups: ToolGroupInfo[]; enabledGroupIds: string[] } {
  return {
    groups: [
      {
        id: 'core',
        name: 'Core',
        description: 'Always-available tools',
        toolCount: 3,
        tools: ['get_time', 'search_tools', 'use_tool'],
        enabled: true,
        alwaysOn: true,
        defaultEnabled: true,
      },
      {
        id: 'web',
        name: 'Web',
        description: 'Fetch and search the web',
        toolCount: 2,
        tools: ['web_fetch', 'web_search'],
        enabled: false,
        alwaysOn: false,
        defaultEnabled: false,
      },
    ],
    enabledGroupIds: ['core'],
  };
}

let toastApi: ReturnType<typeof useToast> | null = null;
function ToastHandle() {
  toastApi = useToast();
  return null;
}

function mount() {
  return render(
    <MemoryRouter initialEntries={['/?tab=groups']}>
      <ToastProvider>
        <ToastHandle />
        <ToolGroupsPage />
      </ToastProvider>
    </MemoryRouter>
  );
}

const summary = (c: HTMLElement) => c.querySelector('header p')?.textContent;

const webToggle = (c: HTMLElement) =>
  c.querySelector<HTMLButtonElement>('button[aria-label$=" Web"]')!;

afterEach(() => {
  cleanup();
  localStorage.clear();
  vi.restoreAllMocks();
});

describe('ToolGroupsPage', () => {
  it('mounts, loads the groups and renders always-on + optional sections', async () => {
    mockGetToolGroups.mockReset().mockResolvedValue(groups());
    const c = mount();
    await flushAsyncUpdates();
    expect(mockGetToolGroups).toHaveBeenCalledTimes(1);
    expect(hasText(c, 'Always Enabled')).toBe(true);
    expect(hasText(c, 'Optional')).toBe(true);
    expect(summary(c)).toBe('1 groups enabled (3 tools available)');
    expect(webToggle(c).getAttribute('aria-label')).toBe('Enable Web');
  });

  it('renders an empty list without crashing', async () => {
    mockGetToolGroups.mockReset().mockResolvedValue({ groups: [], enabledGroupIds: [] });
    const c = mount();
    await flushAsyncUpdates();
    expect(summary(c)).toBe('0 groups enabled (0 tools available)');
  });

  it('survives a failing load with an error toast', async () => {
    mockGetToolGroups.mockReset().mockRejectedValue(new Error('500'));
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mount();
    await flushAsyncUpdates();
    expect(hasText(document.body, 'Failed to load tool groups')).toBe(true);
  });

  it('saves the enabled group ids', async () => {
    mockGetToolGroups.mockReset().mockResolvedValue(groups());
    mockSaveToolGroups.mockReset().mockResolvedValue({ enabledGroupIds: ['core', 'web'] });
    const c = mount();
    await flushAsyncUpdates();
    act(() => webToggle(c).click());
    const save = Array.from(c.querySelectorAll('button')).find((b) => b.textContent === 'Save')!;
    await act(async () => save.click());
    await flushAsyncUpdates();
    expect(mockSaveToolGroups).toHaveBeenCalledWith(['core', 'web']);
    expect(hasText(c, 'You have unsaved changes')).toBe(false);
  });

  describe('toast context changes (F1040)', () => {
    it('an unrelated toast does not refetch or discard unsaved toggles', async () => {
      mockGetToolGroups.mockReset().mockResolvedValue(groups());
      const c = mount();
      await flushAsyncUpdates();
      act(() => webToggle(c).click());
      act(() => toastApi!.info('Background notification'));
      await flushAsyncUpdates();
      for (const b of Array.from(
        document.querySelectorAll<HTMLButtonElement>('button[aria-label="Dismiss"]')
      )) {
        act(() => b.click());
      }
      await flushAsyncUpdates();
      expect(mockGetToolGroups).toHaveBeenCalledTimes(1);
      expect(webToggle(c).getAttribute('aria-label')).toBe('Disable Web');
      expect(hasText(c, 'You have unsaved changes')).toBe(true);
    });

    it('a failed load is not re-fired by its own error toast', async () => {
      mockGetToolGroups.mockReset().mockRejectedValue(new Error('500'));
      vi.spyOn(console, 'error').mockImplementation(() => {});
      mount();
      await flushAsyncUpdates();
      await flushAsyncUpdates();
      expect(mockGetToolGroups).toHaveBeenCalledTimes(1);
    });
  });
});
