// @vitest-environment happy-dom

/**
 * usePinnedItems — pin/unpin maps onto LayoutConfig sidebar sections.
 *
 * A pinned path is represented either by a nav item section (id === path) or by a
 * data section whose registry route is the path ('extensions' → '/skills'). The
 * a customized config can carry both forms for '/claws', so these tests pin the mapping
 * in both directions.
 */

import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { act, createElement, type ReactNode } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { LayoutConfigProvider, useLayoutConfig } from './useLayoutConfig';
import { usePinnedItems } from './usePinnedItems';

type Hooks = {
  pinned: ReturnType<typeof usePinnedItems>;
  layout: ReturnType<typeof useLayoutConfig>;
};

let root: Root | null = null;

function mount(): { current: Hooks } {
  const result = { current: null as unknown as Hooks };
  const container = document.createElement('div');
  document.body.appendChild(container);
  function Probe() {
    result.current = { pinned: usePinnedItems(), layout: useLayoutConfig() };
    return null;
  }
  act(() => {
    root = createRoot(container);
    root.render(
      createElement(LayoutConfigProvider, null, createElement(Probe) as unknown as ReactNode)
    );
  });
  return result;
}

const sectionIds = (r: { current: Hooks }) =>
  r.current.layout.getSidebarSections().map((s) => s.id);

/** Same call shape as CustomizePage.handleTogglePin. */
function toggle(r: { current: Hooks }, path: string) {
  const isPinned = r.current.pinned.pinnedItems.includes(path);
  act(() => {
    r.current.pinned.setPinnedItems((prev) =>
      isPinned ? prev.filter((p) => p !== path) : [...prev, path]
    );
  });
}

describe('usePinnedItems', () => {
  beforeEach(() => localStorage.clear());
  afterEach(() => {
    if (root) act(() => root!.unmount());
    root = null;
    document.body.innerHTML = '';
  });

  it('lists each pinned path once even when a link and its data section both exist', () => {
    const r = mount();
    act(() => {
      r.current.layout.addSidebarSection('/claws');
      r.current.layout.addSidebarSection('claws');
    });
    const items = r.current.pinned.pinnedItems;
    expect(items).toContain('/claws');
    expect(new Set(items).size).toBe(items.length);
  });

  it('unpinning /claws removes the /claws link and leaves the path un-pinned', () => {
    const r = mount();
    act(() => {
      r.current.layout.addSidebarSection('/claws');
      r.current.layout.addSidebarSection('claws');
    });
    toggle(r, '/claws');
    expect(r.current.pinned.pinnedItems).not.toContain('/claws');
    expect(sectionIds(r)).not.toContain('/claws');
    expect(sectionIds(r)).toContain('/dashboard');
  });

  it('unpinning /agentic removes the /agentic link', () => {
    const r = mount();
    act(() => r.current.layout.addSidebarSection('/agentic'));
    toggle(r, '/agentic');
    expect(r.current.pinned.pinnedItems).not.toContain('/agentic');
    expect(sectionIds(r)).not.toContain('/agentic');
  });

  it('pins and unpins data sections whose id differs from their route', () => {
    const r = mount();
    toggle(r, '/skills');
    expect(sectionIds(r)).toContain('extensions');
    expect(r.current.pinned.pinnedItems).toContain('/skills');
    toggle(r, '/skills');
    expect(sectionIds(r)).not.toContain('extensions');
    expect(r.current.pinned.pinnedItems).not.toContain('/skills');
  });

  it('keeps nav-only and same-name data sections working', () => {
    const r = mount();
    toggle(r, '/dashboard');
    expect(sectionIds(r)).not.toContain('/dashboard');
    toggle(r, '/goals');
    expect(sectionIds(r)).toContain('goals');
    expect(r.current.pinned.pinnedItems).toContain('/goals');
  });

  it('unpin-all keeps core and non-route sections', () => {
    const r = mount();
    act(() => r.current.pinned.setPinnedItems([]));
    expect(r.current.pinned.pinnedItems).toEqual([]);
    expect(sectionIds(r)).toEqual(expect.arrayContaining(['search', 'customize', 'recents']));
  });

  it('reorders shortcuts while preserving data section styles and non-route controls', () => {
    const r = mount();
    const current = r.current.pinned.pinnedItems;
    const expected = [...current].reverse();
    const before = r.current.layout.getSidebarSections();
    act(() => r.current.pinned.setPinnedItems(expected));
    expect(r.current.pinned.pinnedItems).toEqual(expected);
    expect(r.current.layout.getSidebarSections().find((s) => s.id === 'workflows')?.style).toBe(
      before.find((s) => s.id === 'workflows')?.style
    );
    expect(sectionIds(r)).toEqual(expect.arrayContaining(['search', 'customize', 'recents']));
    act(() => root!.unmount());
    root = null;
    const restored = mount();
    expect(restored.current.pinned.pinnedItems).toEqual(expected);
  });

  it('applies consecutive functional pin updates to the latest configuration', () => {
    const r = mount();
    act(() => {
      r.current.pinned.setPinnedItems((prev) => prev.filter((p) => p !== '/'));
      r.current.pinned.setPinnedItems((prev) => [...prev, '/']);
    });
    expect(r.current.pinned.pinnedItems.at(-1)).toBe('/');
    expect(r.current.pinned.pinnedItems.filter((p) => p === '/')).toHaveLength(1);
  });
});
