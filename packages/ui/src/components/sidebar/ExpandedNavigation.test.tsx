// @vitest-environment happy-dom

import { act, type ComponentProps } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, render } from '../../test-harness';
import type { SidebarDataSectionDef, SidebarItem } from '../../constants/sidebar-sections';
import { SidebarDataSection } from './SidebarDataSection';
import { RecentsList } from './RecentsList';

vi.mock('../../hooks/useWebSocket', () => ({ useGateway: () => ({ subscribe: () => () => {} }) }));
const fetchItems = vi.fn<() => Promise<SidebarItem[]>>();
const onClose = vi.fn();
const onToggle = vi.fn();
const longTitle = 'A workflow with a complete and descriptive title';
const definition: SidebarDataSectionDef = {
  id: 'workflows',
  icon: () => null,
  route: '/workflows',
  group: 'ai',
  maxItems: 5,
  showPlus: true,
  fetchItems,
};

function mountSection({
  path = '/workflows/wf-1',
  collapsed = false,
  style = 'accordion',
  id = 'workflows',
  route = '/workflows',
}: {
  path?: string;
  collapsed?: boolean;
  style?: 'accordion' | 'flat';
  id?: string;
  route?: string;
} = {}) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <SidebarDataSection
        def={{ ...definition, id, route }}
        config={{ id, order: 0, style }}
        collapsed={collapsed}
        onToggleCollapse={onToggle}
        onCloseCustomize={onClose}
      />
    </MemoryRouter>
  );
}

beforeEach(() => {
  vi.clearAllMocks();
  fetchItems
    .mockReset()
    .mockResolvedValue([{ id: 'wf-1', label: longTitle, route: '/workflows/wf-1' }]);
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Expanded sidebar navigation', () => {
  it('renders flat sections as active links without fetching their children', () => {
    const container = mountSection({ style: 'flat' });
    const link = container.querySelector('a[href="/workflows"]');
    expect(link).not.toBeNull();
    expect(link?.getAttribute('aria-current')).toBe('page');
    expect(fetchItems).not.toHaveBeenCalled();
  });

  it('marks the active child and preserves its full title', async () => {
    const container = mountSection();
    await flushAsyncUpdates();
    const link = container.querySelector<HTMLAnchorElement>('a[href="/workflows/wf-1"]');
    expect(link).not.toBeNull();
    expect(link?.textContent).toContain(longTitle);
    expect(link?.getAttribute('aria-current')).toBe('page');
    act(() => link!.click());
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it('distinguishes workspace links that use different query parameters', async () => {
    fetchItems.mockResolvedValue([
      { id: 'one', label: 'First workspace', route: '/workspaces?id=one' },
      { id: 'two', label: 'Second workspace', route: '/workspaces?id=two' },
    ]);
    const container = mountSection({
      id: 'workspaces',
      route: '/workspaces',
      path: '/workspaces?id=two&tab=files',
    });
    await flushAsyncUpdates();
    expect(
      container.querySelector('a[href="/workspaces?id=one"]')?.getAttribute('aria-current')
    ).toBeNull();
    expect(
      container.querySelector('a[href="/workspaces?id=two"]')?.getAttribute('aria-current')
    ).toBe('page');
  });

  it('shows a load error instead of a false empty state and supports retry', async () => {
    vi.spyOn(console, 'warn').mockImplementation(() => {});
    fetchItems.mockRejectedValueOnce(new Error('offline'));
    const container = mountSection();
    await flushAsyncUpdates();
    expect(container.textContent).toContain("Couldn't load workflows");
    expect(container.textContent).not.toContain('No workflows');
    const retry = container.querySelector<HTMLButtonElement>(
      '[aria-label="Retry loading Workflows"]'
    );
    expect(retry).not.toBeNull();
    act(() => retry!.click());
    await flushAsyncUpdates();
    expect(container.querySelector('a[href="/workflows/wf-1"]')).not.toBeNull();
    expect(fetchItems).toHaveBeenCalledTimes(2);
  });

  it('exposes the group collapse state to keyboard and assistive technology', () => {
    const container = mountSection({ collapsed: true });
    const button = container.querySelector<HTMLButtonElement>('[aria-label="Expand Workflows"]')!;
    expect(button.getAttribute('aria-expanded')).toBe('false');
    act(() => button.click());
    expect(onToggle).toHaveBeenCalledTimes(1);
  });
});

const onRecentClick = vi.fn();
const onStartEdit = vi.fn();
const onDeleteConv = vi.fn(async () => {});
function mountRecents(overrides: Partial<ComponentProps<typeof RecentsList>> = {}) {
  const props: ComponentProps<typeof RecentsList> = {
    groups: [
      {
        label: 'Today',
        items: [
          {
            id: 'conv-1',
            title: 'Planning',
            messageCount: 1,
            isArchived: false,
            createdAt: '2026-10-28T00:00:00Z',
            updatedAt: '2026-10-28T00:00:00Z',
            source: 'web',
          },
        ],
      },
    ],
    optimisticEntries: [{ id: 'draft-1', title: 'Draft' }],
    search: '',
    onSearchChange: vi.fn(),
    isLoading: false,
    isEmpty: false,
    total: 1,
    hasNoResults: false,
    availablePlatforms: new Set(),
    sourceFilter: 'all',
    onSourceFilterChange: vi.fn(),
    editingId: null,
    editTitle: '',
    onEditTitleChange: vi.fn(),
    onStartEdit,
    onCommitEdit: vi.fn(async () => {}),
    onCancelEdit: vi.fn(),
    activeConversationId: 'conv-1',
    onRecentClick,
    onDeleteConv,
    onAllConversationsClick: vi.fn(),
    collapsed: false,
    onToggleCollapse: onToggle,
    ...overrides,
  };
  return render(
    <MemoryRouter>
      <RecentsList {...props} />
    </MemoryRouter>
  );
}

describe('Recent conversation controls', () => {
  it('offers named native controls for saved and optimistic conversations', () => {
    const container = mountRecents();
    const open = container.querySelector<HTMLButtonElement>('button[aria-label="Open Planning"]');
    expect(open).not.toBeNull();
    expect(open?.getAttribute('aria-current')).toBe('page');
    act(() => {
      open!.focus();
      open!.click();
    });
    expect(document.activeElement).toBe(open);
    expect(onRecentClick).toHaveBeenCalledWith('conv-1');
    const draft = container.querySelector<HTMLButtonElement>('button[aria-label="Open Draft"]');
    expect(draft).not.toBeNull();
    act(() => draft!.click());
    expect(onRecentClick).toHaveBeenLastCalledWith('draft-1');
  });

  it('keeps rename and delete separate from opening a conversation', () => {
    const container = mountRecents();
    const rename = container.querySelector<HTMLButtonElement>('[aria-label="Rename Planning"]');
    const remove = container.querySelector<HTMLButtonElement>('[aria-label="Delete Planning"]');
    expect(rename).not.toBeNull();
    expect(remove).not.toBeNull();
    expect(container.querySelector('button button')).toBeNull();
    act(() => {
      rename!.click();
      remove!.click();
    });
    expect(onStartEdit).toHaveBeenCalledTimes(1);
    expect(onDeleteConv).toHaveBeenCalledWith('conv-1', expect.anything());
    expect(onRecentClick).not.toHaveBeenCalled();
  });
});
