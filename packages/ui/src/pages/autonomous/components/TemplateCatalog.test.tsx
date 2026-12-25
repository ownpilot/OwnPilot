// @vitest-environment happy-dom
import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '../../../test-harness';
import { TemplateCatalog } from './TemplateCatalog';
afterEach(cleanup);
describe('Scheduled profile catalog', () => {
  it('selects a source-backed profile and keeps one-shot and team creation in their own views', () => {
    const select = vi.fn();
    const container = render(
      <MemoryRouter>
        <TemplateCatalog onSelect={select} />
      </MemoryRouter>
    );
    const input = container.querySelector<HTMLInputElement>('input')!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(
        input,
        'bookmarks'
      );
      input.dispatchEvent(new Event('input', { bubbles: true }));
    });
    expect(container.textContent).toContain('Saved Source Monitor');
    expect(container.textContent).not.toContain('Daily Briefing');
    const use = Array.from(container.querySelectorAll('button')).find(
      (button) => button.textContent === 'Use This Template'
    )!;
    act(() => use.click());
    expect(select).toHaveBeenCalledWith(
      expect.objectContaining({
        id: 'news-scanner',
        tools: expect.arrayContaining(['fetch_web_page']),
      })
    );
    expect(container.querySelector('a[href="/agents/teams"]')).not.toBeNull();
    expect(container.querySelector('a[href="/agents/tasks"]')).not.toBeNull();
    expect(container.textContent).not.toContain('Deploy Crew');
  });
});
