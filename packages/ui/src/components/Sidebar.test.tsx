// @vitest-environment happy-dom

import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '../test-harness';
import { LayoutConfigProvider } from '../hooks/useLayoutConfig';
import { Sidebar } from './Sidebar';
import { DEFAULT_LAYOUT_CONFIG } from '../types/layout-config';
import { STORAGE_KEYS } from '../constants/storage-keys';

const onToggle = vi.fn();
const onMenu = vi.fn();
const onMenuOpen = vi.fn();
const onSearch = vi.fn();
vi.mock('../hooks/useChatStore', () => ({
  useChatStore: () => ({ sessionId: null, messages: [], sessionTabs: [] }),
}));
vi.mock('../hooks/useSidebarRecents', () => ({
  useSidebarRecents: () => ({ conversations: [], groups: [], isLoading: false }),
}));
vi.mock('./ConfirmDialog', () => ({ useDialog: () => ({ confirm: vi.fn() }) }));
vi.mock('./ToastProvider', () => ({ useToast: () => ({ error: vi.fn() }) }));
vi.mock('./sidebar/SidebarFooter', () => ({ SidebarFooter: () => null }));
vi.mock('./sidebar/SidebarDataSection', () => ({
  SidebarDataSection: ({
    config,
    collapsed,
    onToggleCollapse,
  }: {
    config: { id: string };
    collapsed: boolean;
    onToggleCollapse: () => void;
  }) => (
    <button
      aria-label={`Toggle ${config.id}`}
      data-collapsed={collapsed}
      onClick={onToggleCollapse}
    />
  ),
}));
vi.mock('./sidebar/RecentsList', () => ({ RecentsList: () => null }));
vi.mock('./icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

function mount(isCollapsed: boolean, isMenuOpen = false) {
  return render(
    <MemoryRouter initialEntries={['/workflows/wf-1']}>
      <LayoutConfigProvider>
        <Sidebar
          isCollapsed={isCollapsed}
          onToggleCollapsed={onToggle}
          onSearchOpen={onSearch}
          onCustomizeToggle={onMenu}
          onCustomizeOpen={onMenuOpen}
          isCustomizeOpen={isMenuOpen}
          onCloseCustomize={() => {}}
          wsStatus="connected"
          badgeCounts={{ inbox: 0, tasks: 0 }}
        />
      </LayoutConfigProvider>
    </MemoryRouter>
  );
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});
afterEach(() => {
  cleanup();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

function pointAt(element: Element, type = 'pointermove', pointerType = 'mouse') {
  act(() => element.dispatchEvent(new PointerEvent(type, { bubbles: true, pointerType })));
}

function setupHover() {
  vi.useFakeTimers();
  vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList);
  const container = mount(true);
  return container.querySelector<HTMLButtonElement>('[aria-label="Menu"]')!;
}

describe('Sidebar quick access', () => {
  it('restores expanded-menu group preferences independently of main-menu groups', () => {
    localStorage.setItem(STORAGE_KEYS.GROUP_COLLAPSE, JSON.stringify({ workflows: false }));
    const container = mount(false);
    const toggle = container.querySelector<HTMLButtonElement>('[aria-label="Toggle workflows"]')!;
    expect(toggle.getAttribute('data-collapsed')).toBe('false');
    act(() => toggle.click());
    expect(toggle.getAttribute('data-collapsed')).toBe('true');
    cleanup();
    const restored = mount(false);
    expect(
      restored.querySelector('[aria-label="Toggle workflows"]')?.getAttribute('data-collapsed')
    ).toBe('true');
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.GROUP_COLLAPSE)!).workflows).toBe(false);
  });

  it('opens the full menu after a deliberate mouse hover without toggling it', () => {
    const button = setupHover();
    pointAt(button);
    expect(onMenuOpen).not.toHaveBeenCalled();
    act(() => vi.advanceTimersByTime(350));
    expect(onMenuOpen).toHaveBeenCalledTimes(1);
    expect(onMenu).not.toHaveBeenCalled();
  });

  it('cancels a passing hover before the pointer reaches the pinned shortcuts', () => {
    const button = setupHover();
    pointAt(button);
    act(() => vi.advanceTimersByTime(100));
    pointAt(button, 'pointerout');
    act(() => vi.advanceTimersByTime(1000));
    expect(onMenuOpen).not.toHaveBeenCalled();
  });

  it('does not reopen under a stationary pointer when an overlay disappears', () => {
    const button = setupHover();
    pointAt(button, 'pointerover');
    act(() => vi.advanceTimersByTime(1000));
    expect(onMenuOpen).not.toHaveBeenCalled();
  });

  it('cancels pending hover when the menu is opened by clicking', () => {
    const button = setupHover();
    pointAt(button);
    act(() => button.click());
    act(() => vi.advanceTimersByTime(1000));
    expect(onMenu).toHaveBeenCalledTimes(1);
    expect(onMenuOpen).not.toHaveBeenCalled();
  });

  it('does not open on touch or pen hover', () => {
    const button = setupHover();
    pointAt(button, 'pointermove', 'touch');
    pointAt(button, 'pointermove', 'pen');
    act(() => vi.advanceTimersByTime(1000));
    expect(onMenuOpen).not.toHaveBeenCalled();
  });

  it('ignores hover on a device without a fine hover pointer', () => {
    const button = setupHover();
    vi.mocked(window.matchMedia).mockReturnValue({ matches: false } as MediaQueryList);
    pointAt(button);
    act(() => vi.advanceTimersByTime(1000));
    expect(onMenuOpen).not.toHaveBeenCalled();
  });

  it('does not schedule another opening when the menu is already open', () => {
    vi.useFakeTimers();
    vi.spyOn(window, 'matchMedia').mockReturnValue({ matches: true } as MediaQueryList);
    const container = mount(true, true);
    pointAt(container.querySelector('[aria-label="Menu"]')!);
    act(() => vi.advanceTimersByTime(1000));
    expect(onMenuOpen).not.toHaveBeenCalled();
  });

  it('discards pending hover when the sidebar unmounts', () => {
    const button = setupHover();
    pointAt(button);
    cleanup();
    act(() => vi.advanceTimersByTime(1000));
    expect(onMenuOpen).not.toHaveBeenCalled();
  });

  it('keeps shortcuts visible with names in the compact rail', () => {
    const container = mount(true);
    expect(container.querySelector('[data-testid="sidebar"]')?.classList.contains('w-20')).toBe(
      true
    );
    expect(container.querySelectorAll('a[href="/agents"]').length).toBe(1);
    expect(container.querySelector('a[href="/agents"]')?.getAttribute('title')).toBe('Agents');
    expect(container.querySelector('a[href="/workflows"]')?.getAttribute('title')).toBe(
      'Workflows'
    );
    expect(container.querySelector('a[href="/workflows"]')?.textContent).toContain('Workflows');
    expect(
      container.querySelector('a[href="/workflows"] span')?.classList.contains('sr-only')
    ).toBe(false);
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Menu"]')!.click());
    expect(onMenu).toHaveBeenCalledTimes(1);
    act(() =>
      container.querySelector<HTMLButtonElement>('[aria-label="Expand quick access"]')!.click()
    );
    expect(onToggle).toHaveBeenCalledTimes(1);
  });

  it('deduplicates customized runtime links and data panels through their legacy aliases', () => {
    localStorage.setItem(
      STORAGE_KEYS.LAYOUT_CONFIG,
      JSON.stringify({
        ...DEFAULT_LAYOUT_CONFIG,
        sidebar: {
          ...DEFAULT_LAYOUT_CONFIG.sidebar,
          sections: [
            ...DEFAULT_LAYOUT_CONFIG.sidebar.sections,
            { id: '/claws', order: 20 },
            { id: 'claws', order: 21, style: 'accordion' },
          ],
        },
      })
    );
    const container = mount(true);
    expect(container.querySelectorAll('a[href="/agents/runners"]')).toHaveLength(1);
    expect(container.querySelector('a[href="/agents/runners"]')?.getAttribute('title')).toBe(
      'Runners'
    );
  });

  it('keeps the full menu reachable when quick access is expanded', () => {
    const container = mount(false);
    expect(container.querySelectorAll('[data-testid="sidebar-customize-link"]').length).toBe(1);
    expect(container.querySelector('[aria-label="Collapse quick access"]')).not.toBeNull();
    act(() => container.querySelector<HTMLButtonElement>('[aria-label="Menu"]')!.click());
    expect(onMenu).toHaveBeenCalledTimes(1);
  });
});
