// @vitest-environment happy-dom

/**
 * The server gives nothing about the database without the admin key. The page asked for it
 * without one and stayed empty, and its Restore and Delete buttons did nothing.
 */

import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import { ThemeProvider } from '../hooks/useTheme';
import { SystemPage } from './SystemPage';

const api = vi.hoisted(() => ({
  health: vi.fn(),
  toolDependencies: vi.fn(),
  databaseStats: vi.fn(),
  listBackups: vi.fn(),
  databaseOperation: vi.fn(),
  databaseOperationStatus: vi.fn(),
  deleteBackup: vi.fn(),
  downloadBackup: vi.fn(),
  importCsv: vi.fn(),
}));
const confirm = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn(), warning: vi.fn() }));

vi.mock('../api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  systemApi: api,
}));
vi.mock('../components/ConfirmDialog', () => ({ useDialog: () => ({ confirm }) }));
vi.mock('../components/ToastProvider', () => ({ useToast: () => toast }));
vi.mock('../components/icons', async () => (await import('../test-harness')).createIconStubs());

const KEY = 'the-admin-key-of-this-server-1234';
const backup = {
  filename: 'backup-1.sql',
  size: 2048,
  sizeHuman: '2 KB',
  createdAt: '2026-12-29T10:00:00.000Z',
  modifiedAt: '2026-12-29T10:00:00.000Z',
  type: 'sql' as const,
};

async function mount(tab = 'database') {
  const container = render(
    <MemoryRouter initialEntries={[`/settings/system?tab=${tab}`]}>
      <ThemeProvider>
        <SystemPage />
      </ThemeProvider>
    </MemoryRouter>
  );
  await flushAsyncUpdates();
  return container;
}

async function enterKey(container: HTMLElement) {
  const input = container.querySelector('input[type="password"]') as HTMLInputElement;
  await act(async () => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, KEY);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () => {
    input.dispatchEvent(new KeyboardEvent('keydown', { key: 'Enter', bubbles: true }));
  });
  await flushAsyncUpdates();
}

async function click(container: HTMLElement, label: string) {
  const button = [...container.querySelectorAll('button')].find(
    (b) => b.getAttribute('aria-label') === label || b.textContent?.trim() === label
  );
  if (!button) throw new Error(`no button ${label}`);
  await act(async () => button.click());
  await flushAsyncUpdates();
}

describe('SystemPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.health.mockResolvedValue({
      status: 'healthy',
      version: '9.9.9',
      uptime: 60,
      checks: [],
      database: { type: 'postgres', connected: true, host: 'localhost' },
    });
    api.toolDependencies.mockResolvedValue({
      packages: [],
      cliTools: [],
      summary: { packagesInstalled: 0, packagesTotal: 0, cliInstalled: 0, cliTotal: 0 },
    });
    api.databaseStats.mockResolvedValue({
      database: { size: '12 MB', sizeBytes: 12 },
      tables: [],
      connections: { active: 1, max: 100 },
      version: 'PostgreSQL 18',
    });
    api.listBackups.mockResolvedValue({ backups: [backup], count: 1, backupDir: '/data' });
    api.databaseOperation.mockResolvedValue({ message: 'started' });
    api.databaseOperationStatus.mockResolvedValue({
      isRunning: false,
      lastResult: 'success',
      output: ['Backup saved to: backup-2.sql'],
    });
    confirm.mockResolvedValue(true);
  });
  afterEach(cleanup);

  it('shows the system without an admin key', async () => {
    expect(hasText(await mount('system'), '9.9.9')).toBe(true);
    cleanup();
    const container = await mount();
    expect(hasText(container, 'Connected')).toBe(true);
    expect(hasText(container, 'Enter the admin key to see your backups')).toBe(true);
    expect(api.listBackups).not.toHaveBeenCalled();
  });

  it('survives a gateway that does not answer', async () => {
    api.health.mockRejectedValue(new Error('down'));
    api.toolDependencies.mockRejectedValue(new Error('down'));
    expect(hasText(await mount(), 'Unable to load database status')).toBe(true);
  });

  it('lists the backups once the key is entered, and says when it is refused', async () => {
    const container = await mount();
    api.listBackups.mockRejectedValueOnce(new Error('Admin key required.'));
    await enterKey(container);
    expect(hasText(container, 'Admin key required.')).toBe(true);

    await click(container, 'Refresh');
    expect(api.listBackups).toHaveBeenLastCalledWith(KEY);
    expect(hasText(container, 'backup-1.sql')).toBe(true);
    expect(hasText(container, '12 MB')).toBe(true);
  });

  it('follows a backup to its end', async () => {
    const container = await mount();
    await enterKey(container);
    await click(container, 'Create Backup');
    expect(api.databaseOperation).toHaveBeenCalledWith('backup', { format: 'sql' }, KEY);
    expect(hasText(container, 'Backup saved to: backup-2.sql')).toBe(true);
    expect(container.textContent).toContain('Backup completed successfully!');
    expect(api.listBackups).toHaveBeenCalledTimes(2);
  });

  it('shows why an operation failed', async () => {
    api.databaseOperationStatus.mockResolvedValue({
      isRunning: false,
      lastResult: 'failure',
      lastError: 'pg_dump exited with code 1',
      output: [],
    });
    const container = await mount();
    await enterKey(container);
    await click(container, 'Create Backup');
    expect(hasText(container, 'pg_dump exited with code 1')).toBe(true);
    expect(container.textContent).toContain('Backup failed');
  });

  it('restores and deletes only after a yes', async () => {
    const container = await mount();
    await enterKey(container);

    confirm.mockResolvedValue(false);
    await click(container, 'Restore backup');
    await click(container, 'Delete backup');
    expect(api.databaseOperation).not.toHaveBeenCalled();
    expect(api.deleteBackup).not.toHaveBeenCalled();

    confirm.mockResolvedValue(true);
    await click(container, 'Restore backup');
    expect(api.databaseOperation).toHaveBeenCalledWith(
      'restore',
      { filename: 'backup-1.sql' },
      KEY
    );
    await click(container, 'Delete backup');
    expect(api.deleteBackup).toHaveBeenCalledWith('backup-1.sql', KEY);
  });

  it.each([
    [{ imported: 2, errors: 0, reasons: [] }, 'success', 'Imported 2 rows'],
    [
      { imported: 0, errors: 1, reasons: ['Row 2: bad date'] },
      'warning',
      'Imported 0 rows, 1 refused. Row 2: bad date',
    ],
  ] as const)('tells how a CSV import went: %o', async (result, kind, message) => {
    api.importCsv.mockResolvedValue(result);
    const container = await mount();
    await enterKey(container);
    const input = container.querySelector('#csv-import') as HTMLInputElement;
    Object.defineProperty(input, 'files', { value: [new File(['id'], 'a.csv')] });
    await act(async () => {
      input.dispatchEvent(new Event('change', { bubbles: true }));
    });
    await flushAsyncUpdates();
    expect(toast[kind]).toHaveBeenCalledWith(message);
  });
});
