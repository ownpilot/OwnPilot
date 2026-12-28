// @vitest-environment happy-dom

import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, hasText, render } from '../../../test-harness';
import type { ClawConfig } from '../../../api/endpoints/claws';

const api = vi.hoisted(() => ({
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  delete: vi.fn(),
}));
vi.mock('../../../api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  triggersApi: api,
}));
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('../../../components/ToastProvider', () => ({ useToast: () => toast }));

import { ClawSchedules } from './ClawSchedules';

const claw = { id: 'c1', name: 'News', mode: 'single-shot' } as ClawConfig;
const trigger = (id: string, clawId: string, cron: string, enabled = true) => ({
  id,
  type: 'schedule',
  config: { cron },
  action: { type: 'tool', payload: { tool: 'start_claw', claw_id: clawId } },
  enabled,
  nextFire: null,
});

async function show(config = claw) {
  const container = render(<ClawSchedules claw={config} />);
  await flushAsyncUpdates();
  const click = async (label: string) => {
    const button = [...container.querySelectorAll('button')].find((b) => b.textContent === label);
    await act(async () => button!.click());
    await flushAsyncUpdates();
  };
  return { container, click };
}

describe('ClawSchedules', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.list.mockResolvedValue({
      triggers: [
        trigger('own', 'c1', '0 8 * * *'),
        trigger('other', 'c2', '*/15 * * * *'),
        trigger('off', 'c1', '5 4 * * *', false),
      ],
    });
  });
  afterEach(cleanup);

  it('shows the times of this claw only, and changes them', async () => {
    const { container, click } = await show();
    const items = [...container.querySelectorAll('li')].map((li) => li.textContent);
    expect(items).toHaveLength(2);
    expect(items[0]).toContain('Every morning');
    expect(items[1]).toContain('5 4 * * *');
    expect(items[1]).toContain('paused');

    await click('Pause');
    expect(api.update).toHaveBeenCalledWith('own', { enabled: false });
    await click('Remove');
    expect(api.delete).toHaveBeenCalledWith('own');
    expect(api.list).toHaveBeenCalledTimes(3);
  });

  it('adds a time that starts the claw', async () => {
    const { click } = await show();
    await click('Add');
    expect(api.create).toHaveBeenCalledWith({
      name: 'News: Every morning (8:00)',
      type: 'schedule',
      config: { cron: '0 8 * * *' },
      action: { type: 'tool', payload: { tool: 'start_claw', claw_id: 'c1' } },
      enabled: true,
    });
  });

  it('says what a repeating claw does, and when something fails', async () => {
    api.list.mockRejectedValue(new Error('offline'));
    api.create.mockRejectedValue(new Error('refused'));
    const { container, click } = await show({ ...claw, mode: 'continuous' });
    expect(hasText(container, 'goes on by itself')).toBe(true);
    expect(hasText(container, 'Failed to load the schedules')).toBe(true);
    await click('Add');
    expect(toast.error).toHaveBeenCalledWith('refused');
  });
});
