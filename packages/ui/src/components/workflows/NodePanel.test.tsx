// @vitest-environment happy-dom

import { act, createElement, useState } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { toolsApi } from '../../api';
import { cleanup, flushAsyncUpdates, render } from '../../test-harness';
import { NodeConfigPanel } from './NodeConfigPanel';

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<typeof import('../../api')>()),
  toolsApi: { list: vi.fn(async () => []), execute: vi.fn() },
  providersApi: {
    list: vi.fn(async () => ({ providers: [] })),
    models: vi.fn(async () => ({ models: [] })),
  },
}));

afterEach(cleanup);

/** Keeps the data of one node and merges updates into it, like the editor. */
function open(type: string, initial: Record<string, unknown> = {}) {
  const updates: Record<string, unknown>[] = [];
  let setFromOutside: (data: Record<string, unknown>) => void = () => {};
  let current = initial;
  function Editor() {
    const [data, setData] = useState(initial);
    current = data;
    setFromOutside = setData;
    return createElement(NodeConfigPanel, {
      node: { id: 'n1', type, position: { x: 0, y: 0 }, data },
      upstreamNodes: [],
      onUpdate: (_id, changes) => {
        updates.push(changes);
        setData((before) => ({ ...before, ...changes }));
      },
      onDelete: vi.fn(),
      onClose: vi.fn(),
      className: 'w-80',
    });
  }
  const container = render(createElement(Editor));
  const field = (label: string) => {
    const found = [...container.querySelectorAll('label')].find((l) =>
      l.textContent?.startsWith(label)
    );
    return container.querySelector<HTMLInputElement>(`[id="${found?.htmlFor}"]`)!;
  };
  return {
    container,
    updates,
    field,
    data: () => current,
    replace: (data: Record<string, unknown>) => act(() => setFromOutside(data)),
    type: (target: HTMLElement, value: string) =>
      act(() => {
        const { set } = Object.getOwnPropertyDescriptor(Object.getPrototypeOf(target), 'value')!;
        set!.call(target, value);
        target.dispatchEvent(new Event('input', { bubbles: true }));
        target.dispatchEvent(new Event('change', { bubbles: true }));
      }),
    click: (text: string) =>
      act(() => {
        const button = [...container.querySelectorAll('button')].find(
          (b) => b.textContent?.trim() === text || b.getAttribute('aria-label') === text
        );
        button!.click();
      }),
  };
}

describe('NodePanel', () => {
  it('reports only the changed field', () => {
    const panel = open('filterNode', { label: 'Old', condition: 'a' });
    panel.type(panel.field('Label'), 'New');
    panel.type(panel.field('Output Alias'), 'rows');
    panel.type(panel.field('Retry on failure'), '2');
    panel.type(panel.field('Timeout'), '30000');
    expect(panel.updates).toEqual([
      { label: 'New' },
      { outputAlias: 'rows' },
      { retryCount: 2 },
      { timeoutMs: 30000 },
    ]);
    expect(panel.container.querySelector('h3')!.textContent).toBe('New');
    panel.type(panel.field('Label'), '');
    expect(panel.field('Label').value).toBe('');
  });

  it('gives every panel the width of the editor', () => {
    expect(open('filterNode').container.firstElementChild!.className).toContain('w-80');
  });

  it('shows the result of a node when its run ends, and the config again on demand', () => {
    const panel = open('filterNode', { label: 'Active' });
    expect(panel.container.textContent).not.toContain('Results');
    panel.replace({
      label: 'Active',
      executionStatus: 'error',
      executionDuration: 90_000,
      executionOutput: { left: 3 },
      executionError: 'no array',
      retryAttempts: 1,
    });
    const text = panel.container.textContent;
    for (const part of ['error', '1.5m', 'Failed after 1 retry', 'left', 'no array']) {
      expect(text).toContain(part);
    }
    expect(text).not.toContain('Delete Node');
    panel.click('Config');
    expect(panel.container.textContent).toContain('Delete Node');
  });

  it('shows no results for a note', () => {
    const panel = open('stickyNoteNode', { executionStatus: 'success' });
    expect(panel.container.textContent).not.toContain('Results');
    expect(panel.container.textContent).toContain('Delete Note');
  });
});

describe('NumberField', () => {
  it('stays empty while a new number is typed, and shows the default when left empty', () => {
    const panel = open('llmNode', { label: 'L', provider: 'p', model: 'm' });
    const field = panel.field('Max Tokens');
    act(() => field.focus());
    panel.type(field, '');
    expect(field.value).toBe('');
    panel.type(field, '8000');
    expect(panel.data().maxTokens).toBe(8000);
    panel.type(field, '');
    act(() => field.blur());
    expect(field.value).toBe('4096');
  });
});

describe('KeyValueField', () => {
  const values = (panel: ReturnType<typeof open>) =>
    [...panel.container.querySelectorAll<HTMLInputElement>('[placeholder="Key"]')].map(
      (input) => input.value
    );

  it('stores a new row once it has a name', () => {
    const panel = open('httpRequestNode', { headers: { a: '1' } });
    panel.click('Add Header');
    expect(values(panel)).toEqual(['a', '']);
    const inputs = panel.container.querySelectorAll<HTMLInputElement>('[placeholder="Value"]');
    panel.type(inputs[1]!, '2');
    expect(panel.data().headers).toEqual({ a: '1' });
    expect(values(panel)).toEqual(['a', '']);
    panel.type(panel.container.querySelectorAll<HTMLInputElement>('[placeholder="Key"]')[1]!, 'b');
    expect(panel.data().headers).toEqual({ a: '1', b: '2' });
  });

  it('follows a change from outside, such as undo', () => {
    const panel = open('httpRequestNode', { headers: { a: '1' } });
    panel.replace({ headers: { x: '1', y: '2' } });
    expect(values(panel)).toEqual(['x', 'y']);
  });

  it('reads the list of pairs of older nodes', () => {
    expect(values(open('httpRequestNode', { headers: [{ key: 'old', value: '1' }] }))).toEqual([
      'old',
    ]);
  });
});

describe('ToolConfigPanel', () => {
  it('stores arguments only while they are a JSON object', async () => {
    const panel = open('toolNode', { toolName: 't', toolArgs: { a: 1 } });
    await flushAsyncUpdates();
    panel.type(panel.field('Arguments (JSON)'), '{"a":');
    panel.type(panel.field('Arguments (JSON)'), '5');
    expect(panel.container.textContent).toContain('must be a JSON object');
    expect(panel.updates).toEqual([]);
    panel.type(panel.field('Arguments (JSON)'), '{"a":2}');
    expect(panel.updates).toEqual([{ toolArgs: { a: 2 } }]);
  });

  it('keeps what is typed while a test run is going on', async () => {
    let finish: (value: unknown) => void = () => {};
    vi.mocked(toolsApi.execute).mockReturnValue(
      new Promise((resolve) => (finish = resolve)) as never
    );
    const panel = open('toolNode', { toolName: 't', label: 'Old', toolArgs: {} });
    await flushAsyncUpdates();
    panel.click('Test Run');
    panel.click('Config');
    panel.type(panel.field('Label'), 'New');
    finish('done');
    await flushAsyncUpdates();
    expect(panel.data()).toMatchObject({
      label: 'New',
      executionStatus: 'success',
      executionOutput: 'done',
    });
  });
});
