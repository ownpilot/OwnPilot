// @vitest-environment happy-dom

import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, hasText, render } from '../../test-harness';
import { BackupWizard } from './BackupWizard';

const api = vi.hoisted(() => ({
  listBackups: vi.fn(),
  databaseOperation: vi.fn(),
  databaseOperationStatus: vi.fn(),
}));
vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  systemApi: api,
}));

const button = (container: HTMLElement, text: string) =>
  [...container.querySelectorAll('button')].find((b) => b.textContent?.includes(text))!;

async function press(container: HTMLElement, text: string) {
  await act(async () => button(container, text).click());
  await flushAsyncUpdates();
}

async function mountAt(action: string) {
  const container = render(
    <MemoryRouter>
      <BackupWizard onComplete={() => {}} onCancel={() => {}} />
    </MemoryRouter>
  );
  await press(container, action);
  await press(container, 'Next');
  // The server refuses everything here without the key.
  expect(button(container, 'Next').disabled).toBe(true);
  const input = container.querySelector('input') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, 'key');
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  return container;
}

describe('BackupWizard', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.databaseOperation.mockResolvedValue({ filename: 'backup-1.sql' });
  });
  afterEach(cleanup);

  it('says that a backup is done when it is', async () => {
    api.databaseOperationStatus.mockResolvedValue({ isRunning: false, lastResult: 'success' });
    const container = await mountAt('Create database backup');
    await press(container, 'Next');
    expect(api.databaseOperationStatus).toHaveBeenCalledWith('key');
    expect(hasText(container, 'Backup created: backup-1.sql')).toBe(true);
  });

  it('shows a backup that started and then failed as failed', async () => {
    api.databaseOperationStatus.mockResolvedValue({
      isRunning: false,
      lastResult: 'failure',
      lastError: 'pg_dump exited with code 1',
    });
    const container = await mountAt('Create database backup');
    await press(container, 'Next');
    expect(hasText(container, 'Operation Failed')).toBe(true);
    expect(hasText(container, 'pg_dump exited with code 1')).toBe(true);
  });

  it('loads the list of backups with the key', async () => {
    api.listBackups.mockResolvedValue({ backups: [] });
    const container = await mountAt('Download existing backup');
    await press(container, 'Show backups');
    expect(api.listBackups).toHaveBeenCalledWith('key');
    expect(hasText(container, 'No backups found')).toBe(true);
  });
});
