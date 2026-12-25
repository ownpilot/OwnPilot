// @vitest-environment happy-dom

/**
 * MemoriesTab (Profile > Memories) smoke test + "Add Memory" regressions (round 119).
 *
 * F1191: POST /memories answers `{ memory, message[, deduplicated] }`; the tab used to
 *        prepend that envelope to the list as if it were a memory (blank row).
 * F1192: the API's importance is 0..1 (createMemorySchema max(1)); the tab sent 1/2/3, so
 *        the default "Normal" and "High Priority" were rejected with 400, and every stored
 *        memory rendered with the low-importance dot.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, useState } from 'react';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import { MemoriesTab } from './MemoriesTab';
import type { Memory } from '../api/types';

const mockCreate = vi.fn();
const mockDelete = vi.fn();
const toast = { success: vi.fn(), error: vi.fn(), warning: vi.fn(), info: vi.fn() };

vi.mock('../api/endpoints/personal-data', async (importOriginal) => {
  const orig = await importOriginal<Record<string, unknown>>();
  return {
    ...orig,
    memoriesApi: {
      ...(orig.memoriesApi as Record<string, unknown>),
      create: (...a: unknown[]) => mockCreate(...a),
      delete: (...a: unknown[]) => mockDelete(...a),
    },
  };
});
vi.mock('../components/ToastProvider', () => ({ useToast: () => toast }));
vi.mock('../components/ConfirmDialog', () => ({
  useDialog: () => ({ confirm: vi.fn(async () => true) }),
}));
vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

// GET /memories rows: importance 0..1, JSON dates.
const stored: Memory = {
  id: 'mem-1',
  type: 'preference',
  content: 'Prefers concise answers',
  importance: 0.9,
  createdAt: '2026-10-01T08:00:00.000Z',
  updatedAt: '2026-10-01T08:00:00.000Z',
};
const lowStored: Memory = { ...stored, id: 'mem-2', content: 'Likes tea', importance: 0.2 };

/** POST /memories body for a created memory. */
const created = (content: string, importance: number, id = 'mem-new') => ({
  memory: {
    ...stored,
    id,
    type: 'fact',
    content,
    importance,
    createdAt: '2026-10-09T08:00:00.000Z',
  },
  message: 'Memory created successfully.',
});

function Host({ initial }: { initial: Memory[] }) {
  const [memories, setMemories] = useState(initial);
  return <MemoriesTab memories={memories} onMemoriesChange={setMemories} onLoadAllData={vi.fn()} />;
}

let container: HTMLElement;

function setValue(el: HTMLTextAreaElement | HTMLSelectElement, value: string) {
  const proto = el instanceof HTMLTextAreaElement ? HTMLTextAreaElement : HTMLSelectElement;
  act(() => {
    Object.getOwnPropertyDescriptor(proto.prototype, 'value')!.set!.call(el, value);
    el.dispatchEvent(
      new Event(el instanceof HTMLTextAreaElement ? 'input' : 'change', { bubbles: true })
    );
  });
}

async function add(content: string, importanceLabel?: string) {
  setValue(container.querySelector('textarea')!, content);
  if (importanceLabel) {
    const select = container.querySelectorAll('select')[1]!;
    const option = Array.from(select.options).find((o) => o.textContent === importanceLabel)!;
    setValue(select, option.value);
  }
  const button = Array.from(container.querySelectorAll('button')).find(
    (b) => b.textContent === 'Add Memory'
  )!;
  await act(async () => button.click());
  await flushAsyncUpdates();
}

/** [content, dot class] per rendered memory row. */
function rows() {
  return Array.from(container.querySelectorAll('input[type="checkbox"]')).map((cb) => {
    const row = cb.parentElement!;
    return {
      content: row.querySelector('p')?.textContent ?? '',
      dot: (row.children[1] as HTMLElement).className,
    };
  });
}

describe('MemoriesTab', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });
  afterEach(cleanup);

  it('renders stored memories and the empty state', async () => {
    container = render(<Host initial={[stored]} />);
    await flushAsyncUpdates();
    expect(hasText(container, 'Prefers concise answers')).toBe(true);
    expect(container.textContent).toContain('1 memories stored');
    cleanup();

    container = render(<Host initial={[]} />);
    await flushAsyncUpdates();
    expect(hasText(container, 'No memories yet')).toBe(true);
  });

  it('colours the importance dot on the 0..1 scale (F1192)', async () => {
    container = render(<Host initial={[stored, lowStored]} />);
    await flushAsyncUpdates();
    const [high, low] = rows();
    expect(high!.dot).toContain('bg-error');
    expect(low!.dot).toContain('bg-text-muted');
  });

  it('sends a 0..1 importance for every preset (F1192)', async () => {
    mockCreate.mockImplementation(async (b: { content: string; importance: number }) =>
      created(b.content, b.importance, `id-${b.content}`)
    );
    container = render(<Host initial={[]} />);
    await flushAsyncUpdates();

    await add('default preset');
    await add('low preset', 'Low Priority');
    await add('high preset', 'High Priority');

    const sent = mockCreate.mock.calls.map((c) => (c[0] as { importance: number }).importance);
    expect(sent).toEqual([0.5, 0.3, 0.8]);
    expect(sent.every((v) => v >= 0 && v <= 1)).toBe(true);
  });

  it('adds the created memory from the { memory, message } body (F1191)', async () => {
    mockCreate.mockResolvedValue(created('Lives in Berlin', 0.5));
    container = render(<Host initial={[stored]} />);
    await flushAsyncUpdates();

    await add('Lives in Berlin');

    expect(rows().map((r) => r.content)).toEqual(['Lives in Berlin', 'Prefers concise answers']);
    expect(container.textContent).not.toContain('Invalid Date');
    expect(toast.success).toHaveBeenCalledWith('Memory added');
  });

  it('replaces instead of duplicating a deduplicated memory (F1191)', async () => {
    mockCreate.mockResolvedValue({
      memory: { ...stored, importance: 1 },
      message: 'Similar memory exists, boosted importance instead.',
      deduplicated: true,
    });
    container = render(<Host initial={[stored]} />);
    await flushAsyncUpdates();

    await add('Prefers concise answers');

    expect(rows().map((r) => r.content)).toEqual(['Prefers concise answers']);
  });

  it('keeps the list and reports a failed add', async () => {
    mockCreate.mockRejectedValue(new Error('Validation failed'));
    container = render(<Host initial={[stored]} />);
    await flushAsyncUpdates();

    await add('Will fail');

    expect(rows().map((r) => r.content)).toEqual(['Prefers concise answers']);
    expect(toast.error).toHaveBeenCalledWith('Failed to add memory');
  });
});
