// @vitest-environment happy-dom

/** A menu that somebody arranged before a page was removed still names that page. */

import { act, type ReactNode } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '../test-harness';
import { STORAGE_KEYS } from '../constants/storage-keys';
import { HeaderItemsProvider } from '../hooks/useHeaderItems';
import { LayoutConfigProvider } from '../hooks/useLayoutConfig';
import { DEFAULT_LAYOUT_CONFIG } from '../types/layout-config';
import { HeaderItemsBar } from './HeaderItemsBar';
import { Sidebar } from './Sidebar';
import { ZoneEditor } from './ZoneEditor';

vi.mock('../hooks/useChatStore', () => ({
  useChatStore: () => ({ sessionId: null, messages: [], sessionTabs: [] }),
}));
vi.mock('../hooks/useSidebarRecents', () => ({
  useSidebarRecents: () => ({ conversations: [], groups: [], isLoading: false }),
}));
vi.mock('./ConfirmDialog', () => ({ useDialog: () => ({ confirm: vi.fn() }) }));
vi.mock('./ToastProvider', () => ({ useToast: () => ({ error: vi.fn() }) }));
vi.mock('./sidebar/SidebarFooter', () => ({ SidebarFooter: () => null }));

const REMOVED = ['/pomodoro', '/canvas', '/edge-devices'];

const show = (children: ReactNode) =>
  render(
    <MemoryRouter>
      <LayoutConfigProvider>
        <HeaderItemsProvider>{children}</HeaderItemsProvider>
      </LayoutConfigProvider>
    </MemoryRouter>
  );
const links = (root: ParentNode) =>
  [...root.querySelectorAll('a')].map((link) => link.getAttribute('href'));

beforeEach(() => {
  const items = [...REMOVED, '/notes'];
  localStorage.setItem(
    STORAGE_KEYS.LAYOUT_CONFIG,
    JSON.stringify({
      ...DEFAULT_LAYOUT_CONFIG,
      header: {
        itemDisplayMode: 'icon-text',
        zones: {
          ...DEFAULT_LAYOUT_CONFIG.header.zones,
          left: {
            displayMode: 'icon-text',
            entries: [
              ...items.map((path) => ({ type: 'item', path })),
              { type: 'group', id: 'custom-1', label: 'Mine', items },
            ],
          },
        },
      },
      sidebar: {
        width: 'default',
        sections: [...items, 'edge-devices'].map((id, order) => ({ id, order })),
      },
      customGroups: [{ id: 'custom-1', label: 'Mine', items }],
    })
  );
});
afterEach(() => {
  cleanup();
  localStorage.clear();
});

describe('a stored menu with removed pages', () => {
  it('shows only the pages that exist in the header and its groups', () => {
    const container = show(<HeaderItemsBar />);
    expect(links(container)).toEqual(['/notes']);
    const group = container.querySelector<HTMLButtonElement>('button[aria-expanded]')!;
    act(() => group.click());
    expect(links(document.querySelector('nav[aria-label="Mine shortcuts"]')!)).toEqual(['/notes']);
  });

  it.each([false, true])('shows only the pages that exist in the sidebar (rail: %s)', (rail) => {
    const container = show(
      <Sidebar
        isCollapsed={rail}
        onToggleCollapsed={() => {}}
        onSearchOpen={() => {}}
        onCustomizeToggle={() => {}}
        onCustomizeOpen={() => {}}
        isCustomizeOpen={false}
        onCloseCustomize={() => {}}
        wsStatus="connected"
        badgeCounts={{ inbox: 0, tasks: 0 }}
      />
    );
    expect(links(container)).toContain('/notes');
    for (const page of REMOVED) expect(links(container)).not.toContain(page);
  });

  it.each(['header-left', 'sidebar'] as const)('can be edited: %s', (zone) => {
    expect(show(<ZoneEditor zone={zone} />).textContent).toContain('Notes');
  });
});
