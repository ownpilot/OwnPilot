// @vitest-environment happy-dom
import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

const post = vi.hoisted(() => vi.fn());
vi.mock('../../api', async (importOriginal) => {
  const original = await importOriginal<{ apiClient: Record<string, unknown> }>();
  return { ...original, apiClient: { ...original.apiClient, post } };
});
vi.mock('../../components/icons', async () => {
  const { createIconStubs } = await import('../../test-harness');
  return createIconStubs();
});

import { cleanup, flushAsyncUpdates, hasText, render } from '../../test-harness';
import { TriggerWizard } from './TriggerWizard';

let container: HTMLElement;
async function click(text: string): Promise<void> {
  const button = [...container.querySelectorAll('button')].find((b) =>
    b.textContent?.trim().startsWith(text)
  );
  if (!button) throw new Error(`No button "${text}"`);
  await act(async () => button.click());
  await flushAsyncUpdates();
}
async function type(selector: string, value: string): Promise<void> {
  const field = container.querySelector(selector) as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

describe('TriggerWizard', () => {
  beforeEach(async () => {
    post.mockReset().mockResolvedValue({ trigger: { id: 'trg-1' } });
    container = render(
      <MemoryRouter>
        <TriggerWizard onComplete={vi.fn()} onCancel={vi.fn()} />
      </MemoryRouter>
    );
    await type('input', 'Briefing');
    await click('Schedule');
    await click('Next');
    await type('input', '0 8 * * *');
    await click('Next');
    await click('Send Chat');
    await type('textarea', 'Sum up my day');
  });
  afterEach(cleanup);

  it('makes a trigger whose answer is sent', async () => {
    await click('Next');
    expect(post).toHaveBeenCalledWith(
      '/triggers',
      expect.objectContaining({
        config: { cron: '0 8 * * *' },
        action: { type: 'chat', payload: { message: 'Sum up my day', deliver: true } },
      })
    );
    expect(hasText(container, 'Failed')).toBe(false);
  });

  it('says what went wrong', async () => {
    post.mockRejectedValue(new Error('The server is down'));
    await click('Next');
    expect(hasText(container, 'The server is down')).toBe(true);
  });
});
