// @vitest-environment happy-dom

import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '../test-harness';
import { LayoutConfigProvider } from '../hooks/useLayoutConfig';
import { STORAGE_KEYS } from '../constants/storage-keys';
import { DEFAULT_LAYOUT_CONFIG } from '../types/layout-config';
import { CustomizePage } from './CustomizePage';

const onNavigate = vi.fn();
vi.mock('../components/ToastProvider', () => ({ useToast: () => ({ warning: vi.fn() }) }));

function mount(path = '/agents/runners/runner-1') {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <LayoutConfigProvider>
        <CustomizePage onNavigate={onNavigate} />
      </LayoutConfigProvider>
    </MemoryRouter>
  );
}

function search(container: HTMLElement, value: string) {
  const input = container.querySelector<HTMLInputElement>('[data-testid="customize-search"]')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

beforeEach(() => {
  localStorage.clear();
  vi.clearAllMocks();
});
afterEach(cleanup);

describe('Main menu browsing', () => {
  it('shows only pinned pages when the pinned filter is selected', () => {
    const container = mount();
    const filter = container.querySelector<HTMLButtonElement>(
      '[data-testid="menu-category-pinned"]'
    );
    expect(filter).not.toBeNull();
    act(() => filter!.click());
    expect(filter!.getAttribute('aria-pressed')).toBe('true');
    expect(container.querySelector('[data-testid="customize-item-dashboard"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="customize-item-notes"]')).toBeNull();
    search(container, 'notes');
    expect(container.querySelector('[data-testid="customize-item-notes"]')).not.toBeNull();
  });

  it('explains an empty pinned filter and lets the user return to all pages', () => {
    localStorage.setItem(
      STORAGE_KEYS.LAYOUT_CONFIG,
      JSON.stringify({
        ...DEFAULT_LAYOUT_CONFIG,
        sidebar: { ...DEFAULT_LAYOUT_CONFIG.sidebar, sections: [{ id: 'search', order: 0 }] },
      })
    );
    const container = mount();
    const filter = container.querySelector<HTMLButtonElement>(
      '[data-testid="menu-category-pinned"]'
    );
    expect(filter).not.toBeNull();
    act(() => filter!.click());
    expect(container.textContent).toContain('No pinned pages yet');
    const browse = container.querySelector<HTMLButtonElement>('[aria-label="Browse all pages"]');
    expect(browse).not.toBeNull();
    act(() => browse!.click());
    expect(container.querySelector('[data-testid="customize-item-notes"]')).not.toBeNull();
  });

  it('finds a saved feature shortcut by its current name and unpins its legacy target', () => {
    localStorage.setItem(
      STORAGE_KEYS.LAYOUT_CONFIG,
      JSON.stringify({
        ...DEFAULT_LAYOUT_CONFIG,
        sidebar: {
          ...DEFAULT_LAYOUT_CONFIG.sidebar,
          sections: [
            { id: '/coding-agents', order: 0 },
            { id: 'search', order: 1 },
          ],
        },
      })
    );
    const container = mount();
    search(container, 'code');
    const card = container.querySelector('[data-testid="customize-item-agents-code"]');
    expect(card).not.toBeNull();
    expect(card!.querySelector('a')?.getAttribute('href')).toBe('/agents/code');
    const pin = card!.querySelector<HTMLButtonElement>('button')!;
    expect(pin.getAttribute('aria-pressed')).toBe('true');
    act(() => pin.click());
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.LAYOUT_CONFIG)!);
    expect(
      saved.sidebar.sections.some((s: { id: string }) =>
        ['/coding-agents', '/agents/code'].includes(s.id)
      )
    ).toBe(false);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('moves keyboard focus through results and back to search without navigating', () => {
    const container = mount();
    search(container, 'AI');
    const input = container.querySelector<HTMLInputElement>('[data-testid="customize-search"]')!;
    const links = [
      ...container.querySelectorAll<HTMLAnchorElement>('[data-testid^="customize-item-"] a'),
    ];
    expect(links.length).toBeGreaterThan(1);
    const key = (element: HTMLElement, value: string) =>
      act(() =>
        element.dispatchEvent(
          new KeyboardEvent('keydown', { key: value, bubbles: true, cancelable: true })
        )
      );
    act(() => input.focus());
    key(input, 'ArrowDown');
    expect(document.activeElement).toBe(links[0]);
    key(links[0]!, 'ArrowDown');
    expect(document.activeElement).toBe(links[1]);
    key(links[1]!, 'End');
    expect(document.activeElement).toBe(links.at(-1));
    key(links.at(-1)!, 'Home');
    expect(document.activeElement).toBe(links[0]);
    key(links[0]!, 'ArrowUp');
    expect(document.activeElement).toBe(input);
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('shows real workspace and device pages without the mock local-files tab', () => {
    const container = mount();
    expect(container.querySelector('[data-testid="customize-tab-local-files"]')).toBeNull();
    expect(container.querySelector('[data-testid="local-files-tree"]')).toBeNull();
    expect(container.querySelector('a[href="/workspaces"]')).not.toBeNull();
    expect(container.querySelector('a[href="/edge-devices"]')).not.toBeNull();
  });

  it('shows search matches inside a collapsed group without changing its saved state', () => {
    localStorage.setItem(STORAGE_KEYS.GROUP_COLLAPSE, JSON.stringify({ data: false }));
    const container = mount();
    expect(container.querySelector('[data-testid="customize-item-notes"]')).toBeNull();
    search(container, 'notes');
    expect(container.querySelector('[data-testid="customize-item-notes"] a')).not.toBeNull();
    search(container, '');
    expect(container.querySelector('[data-testid="customize-item-notes"]')).toBeNull();
    expect(JSON.parse(localStorage.getItem(STORAGE_KEYS.GROUP_COLLAPSE)!).data).toBe(false);
  });

  it('shows page descriptions and the active parent for a nested route', () => {
    const container = mount();
    const agents = container.querySelector('[data-testid="customize-item-agents"]')!;
    expect(agents.textContent).toContain(
      'Agent runners, code sessions, profiles, teams, and activity'
    );
    expect(agents.getAttribute('data-active')).toBe('true');
    expect(agents.querySelector('a')?.getAttribute('aria-current')).toBe('page');
  });

  it('filters by category while keeping search global', () => {
    const container = mount();
    const category = container.querySelector<HTMLButtonElement>(
      '[data-testid="menu-category-data"]'
    );
    expect(category).not.toBeNull();
    act(() => category!.click());
    expect(container.querySelector('[data-testid="customize-item-notes"]')).not.toBeNull();
    expect(container.querySelector('[data-testid="customize-item-agents"]')).toBeNull();
    search(container, 'agents');
    expect(container.querySelector('[data-testid="customize-item-agents"]')).not.toBeNull();
  });

  it('reorders and unpins shortcuts without navigating away', () => {
    const container = mount();
    const arrange = container.querySelector<HTMLButtonElement>(
      '[aria-label="Arrange quick access"]'
    );
    expect(arrange).not.toBeNull();
    act(() => arrange!.click());
    act(() =>
      container.querySelector<HTMLButtonElement>('[aria-label="Move Dashboard earlier"]')!.click()
    );
    const saved = JSON.parse(localStorage.getItem(STORAGE_KEYS.LAYOUT_CONFIG)!);
    expect(
      saved.sidebar.sections.findIndex((s: { id: string }) => s.id === '/dashboard')
    ).toBeLessThan(saved.sidebar.sections.findIndex((s: { id: string }) => s.id === '/'));
    act(() =>
      container
        .querySelector<HTMLButtonElement>('[aria-label="Remove Dashboard from quick access"]')!
        .click()
    );
    expect(
      container.querySelector('[data-testid="quick-access-items"] a[href="/dashboard"]')
    ).toBeNull();
    expect(
      container
        .querySelector('[data-testid="customize-pin-dashboard"]')
        ?.getAttribute('aria-pressed')
    ).toBe('false');
    expect(onNavigate).not.toHaveBeenCalled();
  });

  it('opens the first search result with Enter and clears the search with Escape', () => {
    const container = mount();
    search(container, 'workflows');
    const input = container.querySelector<HTMLInputElement>('[data-testid="customize-search"]')!;
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true })));
    expect(input.value).toBe('');
    expect(onNavigate).not.toHaveBeenCalled();
    search(container, 'workflows');
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(
      container
        .querySelector('[data-testid="customize-item-workflows"] a')
        ?.getAttribute('aria-current')
    ).toBe('page');
  });

  it('keeps empty search results in the menu when Enter is pressed', () => {
    const container = mount();
    search(container, 'not-a-real-feature-9183');
    const input = container.querySelector<HTMLInputElement>('[data-testid="customize-search"]')!;
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(onNavigate).not.toHaveBeenCalled();
    expect(container.textContent).toContain('No pages match');
  });

  it('opens an exact page-name match before an earlier description match', () => {
    const container = mount();
    search(container, 'notes');
    const input = container.querySelector<HTMLInputElement>('[data-testid="customize-search"]')!;
    act(() => input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true })));
    expect(onNavigate).toHaveBeenCalledTimes(1);
    expect(
      container
        .querySelector('[data-testid="customize-item-notes"] a')
        ?.getAttribute('aria-current')
    ).toBe('page');
  });
});
