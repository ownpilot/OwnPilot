// @vitest-environment happy-dom

import { act } from 'react';
import { MemoryRouter, Outlet, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { LAZY, cleanup, flushAsyncUpdates, render } from '../test-harness';
import { STORAGE_KEYS } from '../constants/storage-keys';
import { DEFAULT_LAYOUT_CONFIG } from '../types/layout-config';
import { Layout } from './Layout';

const viewport = vi.hoisted(() => ({ mobile: false }));
vi.mock('../hooks/useMediaQuery', () => ({ useIsMobile: () => viewport.mobile }));
vi.mock('../hooks/useWebSocket', () => ({ useGateway: () => ({ status: 'connected' }) }));
vi.mock('./Sidebar', () => ({
  Sidebar: (props: {
    isCollapsed?: boolean;
    onToggleCollapsed?: () => void;
    onCustomizeToggle: () => void;
  }) => (
    <aside data-testid="quick-access" data-collapsed={String(!!props.isCollapsed)}>
      <button onClick={props.onCustomizeToggle}>Menu</button>
      <button onClick={props.onToggleCollapsed}>
        {props.isCollapsed ? 'Expand quick access' : 'Collapse quick access'}
      </button>
    </aside>
  ),
}));
vi.mock('./FleetStatusIndicator', () => ({ FleetStatusIndicator: () => null }));
vi.mock('./SecurityBanner', () => ({ SecurityBanner: () => null }));
vi.mock('./RealtimeBridge', () => ({ RealtimeBridge: () => null }));
vi.mock('./StatsPanel', () => ({ StatsPanel: () => null }));
vi.mock('./DebugDrawer', () => ({ DebugDrawer: () => null }));
vi.mock('./MiniChat', () => ({ MiniChat: () => null }));
vi.mock('./MiniTerminal', () => ({ MiniTerminal: () => null }));
vi.mock('./GlobalSearchOverlay', () => ({
  GlobalSearchOverlay: () => (
    <div role="dialog" aria-label="Search">
      Search
    </div>
  ),
}));
vi.mock('./ToastProvider', () => ({ useToast: () => ({ warning: vi.fn() }) }));
vi.mock('./icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

function CurrentPage() {
  const location = useLocation();
  return (
    <div data-testid="current-page">
      {location.pathname + location.search}
      <Outlet />
    </div>
  );
}
async function mount() {
  const container = render(
    <MemoryRouter initialEntries={['/workflows/wf-1?tab=canvas']}>
      <Routes>
        <Route element={<Layout />}>
          <Route path="*" element={<CurrentPage />} />
        </Route>
      </Routes>
    </MemoryRouter>
  );
  await flushAsyncUpdates();
  return container;
}
async function click(container: HTMLElement, label: string) {
  const button = Array.from(container.querySelectorAll('button')).find(
    (button) => button.textContent?.trim() === label || button.getAttribute('aria-label') === label
  );
  expect(button, label).toBeDefined();
  await act(async () => button!.click());
  await flushAsyncUpdates();
  if (label === 'Menu' || label === 'Open menu') {
    await vi.waitFor(async () => {
      await flushAsyncUpdates();
      expect(container.querySelector('[data-testid="customize-items-list"]')).not.toBeNull();
    }, LAZY);
  }
}

beforeEach(() => {
  localStorage.clear();
  viewport.mobile = false;
});
afterEach(cleanup);

function pinHeaderGroups(mode: 'zones' | 'legacy' = 'zones') {
  const work = {
    type: 'group' as const,
    id: 'shared',
    label: 'Work',
    items: ['/agents', '/notes'],
  };
  const personal = { type: 'group' as const, id: 'shared', label: 'Personal', items: ['/tasks'] };
  if (mode === 'legacy') {
    localStorage.setItem(STORAGE_KEYS.HEADER_ITEMS, JSON.stringify([work, personal]));
    return;
  }
  localStorage.setItem(
    STORAGE_KEYS.LAYOUT_CONFIG,
    JSON.stringify({
      ...DEFAULT_LAYOUT_CONFIG,
      header: {
        ...DEFAULT_LAYOUT_CONFIG.header,
        zones: {
          ...DEFAULT_LAYOUT_CONFIG.header.zones,
          left: { displayMode: 'icon', entries: [work] },
          right: { displayMode: 'icon', entries: [personal] },
        },
      },
    })
  );
}

describe('Layout navigation', () => {
  it.each([false, true])(
    'opens settings with the keyboard and navigates through real links (mobile: %s)',
    async (mobile) => {
      viewport.mobile = mobile;
      const container = await mount();
      const trigger = container.querySelector<HTMLButtonElement>('[aria-label="Settings menu"]')!;
      act(() => {
        trigger.focus();
        trigger.dispatchEvent(
          new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
        );
      });
      expect(trigger.getAttribute('aria-expanded')).toBe('true');
      const menu = document.querySelector('nav[aria-label="Settings shortcuts"]');
      expect(menu).not.toBeNull();
      const first = menu!.querySelector('a');
      expect(document.activeElement).toBe(first);
      const providers = menu!.querySelector<HTMLAnchorElement>('a[href="/settings/providers"]')!;
      expect(providers).not.toBeNull();
      await act(async () => providers.click());
      await flushAsyncUpdates();
      expect(document.querySelector('nav[aria-label="Settings shortcuts"]')).toBeNull();
      expect(container.querySelector('[data-testid="current-page"]')?.textContent).toBe(
        '/settings/providers'
      );
    }
  );

  it('returns focus to the settings trigger after Escape', async () => {
    const container = await mount();
    const trigger = container.querySelector<HTMLButtonElement>('[aria-label="Settings menu"]')!;
    act(() => {
      trigger.focus();
      trigger.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })
      );
    });
    const links = document.querySelectorAll<HTMLAnchorElement>(
      'nav[aria-label="Settings shortcuts"] a'
    );
    expect(links.length).toBeGreaterThan(0);
    expect(document.activeElement).toBe(links[links.length - 1]);
    act(() =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Escape', bubbles: true, cancelable: true })
      )
    );
    expect(document.querySelector('nav[aria-label="Settings shortcuts"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
  });

  it('closes settings when focus moves to another header control', async () => {
    pinHeaderGroups();
    const container = await mount();
    await click(container, 'Settings menu');
    const menu = document.querySelector('nav[aria-label="Settings shortcuts"]');
    expect(menu).not.toBeNull();
    const other = container.querySelector<HTMLButtonElement>('[aria-label="Work shortcuts"]')!;
    act(() => menu!.querySelector<HTMLAnchorElement>('a')!.focus());
    act(() => other.focus());
    expect(document.querySelector('nav[aria-label="Settings shortcuts"]')).toBeNull();
    expect(document.activeElement).toBe(other);
  });

  it('replaces search with settings instead of leaving both overlays open', async () => {
    const container = await mount();
    act(() =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true })
      )
    );
    await flushAsyncUpdates();
    expect(container.querySelector('[role="dialog"][aria-label="Search"]')).not.toBeNull();
    await click(container, 'Settings menu');
    expect(container.querySelector('[role="dialog"][aria-label="Search"]')).toBeNull();
    expect(document.querySelector('nav[aria-label="Settings shortcuts"]')).not.toBeNull();
  });

  it.each(['zones', 'legacy'] as const)(
    'opens only one header group through keyboard-generated clicks in %s mode',
    async (mode) => {
      pinHeaderGroups(mode);
      const container = await mount();
      await click(container, 'Work shortcuts');
      expect(document.querySelector('nav[aria-label="Work shortcuts"]')).not.toBeNull();
      await click(container, 'Personal shortcuts');
      expect(document.querySelector('nav[aria-label="Work shortcuts"]')).toBeNull();
      expect(document.querySelector('nav[aria-label="Personal shortcuts"]')).not.toBeNull();
    }
  );

  it('dismisses header groups when the full menu opens without a mouse-down event', async () => {
    pinHeaderGroups();
    const container = await mount();
    await click(container, 'Work shortcuts');
    await click(container, 'Menu');
    expect(document.querySelector('nav[aria-label="Work shortcuts"]')).toBeNull();
    expect(container.querySelector('[role="dialog"][aria-label="Main menu"]')).not.toBeNull();
  });

  it('dismisses header groups when the search shortcut opens an overlay', async () => {
    pinHeaderGroups();
    const container = await mount();
    await click(container, 'Work shortcuts');
    act(() =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true })
      )
    );
    await flushAsyncUpdates();
    expect(document.querySelector('nav[aria-label="Work shortcuts"]')).toBeNull();
    expect(container.querySelector('[role="dialog"][aria-label="Search"]')).not.toBeNull();
  });

  it('replaces the full menu with a header group without stealing focus from its trigger', async () => {
    pinHeaderGroups();
    const container = await mount();
    await click(container, 'Menu');
    const trigger = container.querySelector<HTMLButtonElement>('[aria-label="Work shortcuts"]')!;
    act(() => trigger.focus());
    await click(container, 'Work shortcuts');
    expect(container.querySelector('[role="dialog"][aria-label="Main menu"]')).toBeNull();
    expect(document.querySelector('nav[aria-label="Work shortcuts"]')).not.toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('dismisses a header group for settings without reopening it when settings closes', async () => {
    pinHeaderGroups();
    const container = await mount();
    await click(container, 'Work shortcuts');
    await click(container, 'Settings menu');
    expect(document.querySelector('nav[aria-label="Work shortcuts"]')).toBeNull();
    await click(container, 'Settings menu');
    expect(document.querySelector('nav[aria-label="Work shortcuts"]')).toBeNull();
  });

  it('browses search results with the keyboard and clears a query before closing', async () => {
    const container = await mount();
    await click(container, 'Menu');
    const input = container.querySelector<HTMLInputElement>('[data-testid="customize-search"]')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        'notes'
      );
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    act(() =>
      input.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
      )
    );
    expect(document.activeElement).toBe(
      container.querySelector('[data-testid="customize-item-notes"] a')
    );
    act(() =>
      document.activeElement!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowUp', bubbles: true, cancelable: true })
      )
    );
    expect(document.activeElement).toBe(input);
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(input.value).toBe('');
    expect(container.querySelector('[role="dialog"][aria-label="Main menu"]')).not.toBeNull();
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it('opens the full menu without leaving the current workflow', async () => {
    const container = await mount();
    await click(container, 'Menu');
    expect(container.querySelector('[data-testid="current-page"]')?.textContent).toContain(
      '/workflows/wf-1?tab=canvas'
    );
    expect(container.querySelector('[role="dialog"][aria-label="Main menu"]')).not.toBeNull();
    expect(
      container.querySelector('[data-testid="quick-access"]')?.getAttribute('data-collapsed')
    ).toBe('true');
  });

  it('closes the full menu when selecting a page, including the current page', async () => {
    const container = await mount();
    await click(container, 'Menu');
    const notes = container.querySelector<HTMLAnchorElement>(
      '[data-testid="customize-item-notes"] a'
    );
    expect(notes).not.toBeNull();
    await act(async () => notes!.click());
    await flushAsyncUpdates();
    expect(container.querySelector('[data-testid="current-page"]')?.textContent).toBe('/notes');
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    await click(container, 'Menu');
    await act(async () =>
      container.querySelector<HTMLAnchorElement>('[data-testid="customize-item-notes"] a')!.click()
    );
    await flushAsyncUpdates();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
  });

  it('can collapse and expand quick access and remembers the choice', async () => {
    const container = await mount();
    await click(container, 'Expand quick access');
    expect(
      container.querySelector('[data-testid="quick-access"]')?.getAttribute('data-collapsed')
    ).toBe('false');
    await click(container, 'Collapse quick access');
    expect(localStorage.getItem('ownpilot-sidebar-collapsed')).toBe('true');
    cleanup();
    const restored = await mount();
    expect(
      restored.querySelector('[data-testid="quick-access"]')?.getAttribute('data-collapsed')
    ).toBe('true');
  });

  it('temporarily collapses expanded quick access while the full menu is open', async () => {
    const container = await mount();
    await click(container, 'Expand quick access');
    await click(container, 'Menu');
    expect(
      container.querySelector('[data-testid="quick-access"]')?.getAttribute('data-collapsed')
    ).toBe('true');
    await act(async () =>
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    );
    await flushAsyncUpdates();
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(
      container.querySelector('[data-testid="quick-access"]')?.getAttribute('data-collapsed')
    ).toBe('false');
  });

  it('opens a single full menu on mobile without a second sidebar', async () => {
    viewport.mobile = true;
    const container = await mount();
    await click(container, 'Open menu');
    expect(container.querySelectorAll('[role="dialog"]').length).toBe(1);
    expect(container.querySelector('[data-testid="quick-access"]')).toBeNull();
  });

  it('keeps keyboard focus inside the menu and restores its trigger on Escape', async () => {
    const container = await mount();
    const trigger = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Menu'
    )!;
    trigger.focus();
    await click(container, 'Menu');
    const controls = container
      .querySelector('[role="dialog"]')!
      .querySelectorAll<HTMLElement>('button, a[href], input');
    const first = controls[0]!;
    const last = controls[controls.length - 1]!;
    last.focus();
    act(() =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'Tab', bubbles: true, cancelable: true })
      )
    );
    expect(document.activeElement).toBe(first);
    act(() =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', {
          key: 'Tab',
          shiftKey: true,
          bubbles: true,
          cancelable: true,
        })
      )
    );
    expect(document.activeElement).toBe(last);
    await act(async () =>
      document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    );
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('dismisses the menu from its backdrop without replacing page content', async () => {
    const container = await mount();
    await click(container, 'Menu');
    await act(async () =>
      container.querySelector<HTMLElement>('[data-testid="main-menu-backdrop"]')!.click()
    );
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.querySelector('[data-testid="current-page"]')?.textContent).toBe(
      '/workflows/wf-1?tab=canvas'
    );
  });

  it('replaces the menu with search instead of stacking navigation overlays', async () => {
    const container = await mount();
    await click(container, 'Menu');
    await act(async () =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'k', ctrlKey: true, bubbles: true, cancelable: true })
      )
    );
    await flushAsyncUpdates();
    expect(container.querySelector('[role="dialog"][aria-label="Main menu"]')).toBeNull();
    expect(container.querySelector('[role="dialog"][aria-label="Search"]')).not.toBeNull();
  });

  it('keeps individual pinning without obsolete group pin controls', async () => {
    const container = await mount();
    await click(container, 'Menu');
    expect(container.querySelector('[aria-label="Pin Personal Data to sidebar"]')).toBeNull();
    const pin = container.querySelector<HTMLButtonElement>('[data-testid="customize-pin-notes"]')!;
    await act(async () => pin.click());
    await flushAsyncUpdates();
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    const config = JSON.parse(localStorage.getItem(STORAGE_KEYS.LAYOUT_CONFIG)!);
    expect(config.sidebar.sections.some((section: { id: string }) => section.id === 'notes')).toBe(
      true
    );
  });
});
