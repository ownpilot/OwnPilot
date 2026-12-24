// @vitest-environment happy-dom

import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '../test-harness';
import { HeaderGroup } from './HeaderGroup';
import { HeaderItem } from './HeaderItem';
import { NAV_ITEM_MAP } from '../constants/nav-items';

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe('Header shortcuts', () => {
  it('closes when keyboard focus leaves and does not steal focus on a later Escape', () => {
    const container = render(
      <MemoryRouter>
        <HeaderGroup config={{ type: 'group', id: 'work', label: 'Work', items: ['/notes'] }} />
        <button aria-label="Outside">Outside</button>
      </MemoryRouter>
    );
    act(() => container.querySelector('button')!.click());
    const link = document.querySelector<HTMLAnchorElement>('nav[aria-label="Work shortcuts"] a')!;
    const outside = container.querySelector<HTMLButtonElement>('[aria-label="Outside"]')!;
    act(() => link.focus());
    act(() => outside.focus());
    expect(document.querySelector('nav[aria-label="Work shortcuts"]')).toBeNull();
    act(() =>
      outside.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    );
    expect(document.activeElement).toBe(outside);
  });

  it('uses real links and highlights the current parent page', () => {
    const container = render(
      <MemoryRouter initialEntries={['/agents/runners/one']}>
        <HeaderItem item={NAV_ITEM_MAP.get('/agents')!} />
      </MemoryRouter>
    );
    const link = container.querySelector('a[href="/agents"]');
    expect(link).not.toBeNull();
    expect(link?.getAttribute('aria-label')).toBe('Agents');
    expect(link?.getAttribute('aria-current')).toBe('page');
  });

  it('opens a group with the keyboard, moves between links and restores focus on Escape', () => {
    const container = render(
      <MemoryRouter initialEntries={['/notes']}>
        <HeaderGroup
          config={{ type: 'group', id: 'work', label: 'Work', items: ['/agents', '/notes'] }}
        />
      </MemoryRouter>
    );
    const trigger = container.querySelector<HTMLButtonElement>('button')!;
    expect(trigger.getAttribute('aria-expanded')).toBe('false');
    act(() => {
      trigger.focus();
      trigger.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
      );
    });
    expect(trigger.getAttribute('aria-expanded')).toBe('true');
    const menu = document.querySelector('nav[aria-label="Work shortcuts"]');
    expect(menu).not.toBeNull();
    const links = menu!.querySelectorAll<HTMLAnchorElement>('a');
    expect(document.activeElement).toBe(links[0]);
    act(() =>
      links[0]!.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'ArrowDown', bubbles: true, cancelable: true })
      )
    );
    expect(document.activeElement).toBe(links[1]);
    expect(links[1]?.getAttribute('aria-current')).toBe('page');
    act(() =>
      links[1]!.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }))
    );
    expect(document.querySelector('nav[aria-label="Work shortcuts"]')).toBeNull();
    expect(document.activeElement).toBe(trigger);
  });

  it('closes the dropdown when navigating and ignores clicks inside it', () => {
    const container = render(
      <MemoryRouter>
        <HeaderGroup
          config={{ type: 'group', id: 'work', label: 'Work', items: ['/agents', '/notes'] }}
        />
      </MemoryRouter>
    );
    act(() => container.querySelector('button')!.click());
    const menu = document.querySelector('nav[aria-label="Work shortcuts"]');
    expect(menu).not.toBeNull();
    act(() => menu!.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
    expect(document.querySelector('nav[aria-label="Work shortcuts"]')).not.toBeNull();
    act(() => menu!.querySelector<HTMLAnchorElement>('a[href="/notes"]')!.click());
    expect(document.querySelector('nav[aria-label="Work shortcuts"]')).toBeNull();
  });

  it('keeps a right-edge dropdown inside the viewport and outside the scrolling strip', () => {
    vi.spyOn(HTMLButtonElement.prototype, 'getBoundingClientRect').mockReturnValue({
      left: window.innerWidth - 24,
      right: window.innerWidth,
      top: 8,
      bottom: 40,
      x: window.innerWidth - 24,
      y: 8,
      width: 24,
      height: 32,
      toJSON: () => ({}),
    });
    const container = render(
      <MemoryRouter>
        <HeaderGroup config={{ type: 'group', id: 'edge', label: 'Edge', items: ['/notes'] }} />
      </MemoryRouter>
    );
    act(() => container.querySelector('button')!.click());
    const menu = document.querySelector<HTMLElement>('nav[aria-label="Edge shortcuts"]')!;
    expect(menu.parentElement).toBe(document.body);
    expect(Number.parseFloat(menu.style.left)).toBeGreaterThanOrEqual(8);
    expect(
      Number.parseFloat(menu.style.left) + Number.parseFloat(menu.style.width)
    ).toBeLessThanOrEqual(window.innerWidth - 8);
    act(() => document.body.dispatchEvent(new MouseEvent('mousedown', { bubbles: true })));
    expect(document.querySelector('nav[aria-label="Edge shortcuts"]')).toBeNull();
  });
});
