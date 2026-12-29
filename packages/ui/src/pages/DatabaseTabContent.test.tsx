// @vitest-environment happy-dom

/**
 * DatabaseTabContent smoke test + JSON import regression (round 119, F1196).
 *
 * systemApi.importJson(data, options, adminKey) builds the `{ data, options }` body
 * itself; the tab passed `{ data, options }` as `data`, so POST /db/import received
 * `{ data: { data, options } }` and rejected every file with 400 (no `tables`).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import { DatabaseTabContent } from './DatabaseTabContent';

const mockImportJson = vi.fn();
const toast = { success: vi.fn(), error: vi.fn() };

vi.mock('../components/ToastProvider', () => ({ useToast: () => toast }));

vi.mock('../api', async (importOriginal) => {
  const orig = await importOriginal<Record<string, unknown>>();
  return {
    ...orig,
    systemApi: {
      ...(orig.systemApi as Record<string, unknown>),
      importJson: (...a: unknown[]) => mockImportJson(...a),
    },
  };
});
vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

const exportFile = { version: '1.0', tables: { notes: [{ id: 'n1' }] } };
const onLoadSystemStatus = vi.fn();
const noop = () => {};

function mount(connected = true, adminKey = 'admin-key') {
  return render(
    <DatabaseTabContent
      databaseStatus={{ type: 'postgres', connected }}
      backups={[]}
      dbStats={null}
      dbOperationRunning={false}
      dbOperationType=""
      dbOperationOutput={[]}
      dbOperationResult={null}
      adminKey={adminKey}
      adminKeyError=""
      onAdminKeyChange={noop}
      onLoadSystemStatus={onLoadSystemStatus}
      onCreateBackup={noop}
      onRunMaintenance={noop}
      onRestoreBackup={noop}
      onDeleteBackup={noop}
      onCsvExport={noop}
      csvExportLoading={null}
      csvImportLoading={false}
      csvImportTable="notes"
      onCsvImportTableChange={noop}
      onCsvImport={noop}
    />
  );
}

async function chooseJson(container: HTMLElement, content: string) {
  const input = container.querySelector('#json-import') as HTMLInputElement;
  const file = new File([content], 'export.json', { type: 'application/json' });
  Object.defineProperty(input, 'files', { value: [file], configurable: true });
  await act(async () => {
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
  await flushAsyncUpdates();
}

describe('DatabaseTabContent', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockImportJson.mockResolvedValue({ message: 'Import started', tables: ['notes'] });
  });
  afterEach(cleanup);

  it('renders the management sections for a connected database', () => {
    const container = mount();
    expect(hasText(container, 'Database Management')).toBe(true);
    expect(hasText(container, 'Import JSON')).toBe(true);
  });

  it('says that an export is not a complete backup, and private', () => {
    const container = mount();
    expect(hasText(container, 'can hold keys')).toBe(true);
    expect(hasText(container, 'a database backup has everything')).toBe(true);
  });

  it('hides the import controls while disconnected', () => {
    const container = mount(false);
    expect(container.querySelector('#json-import')).toBeNull();
  });

  it('passes the parsed export file itself to importJson (F1196)', async () => {
    const container = mount();
    await chooseJson(container, JSON.stringify(exportFile));

    expect(mockImportJson).toHaveBeenCalledWith(exportFile, { truncate: false }, 'admin-key');
    expect(onLoadSystemStatus).toHaveBeenCalledTimes(1);
  });

  it('omits an empty admin key and survives a rejected import', async () => {
    mockImportJson.mockRejectedValue(new Error('400'));
    const container = mount(true, '');
    await chooseJson(container, JSON.stringify(exportFile));

    expect(mockImportJson).toHaveBeenCalledWith(exportFile, { truncate: false }, undefined);
    expect(onLoadSystemStatus).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('400');
  });

  it('does not call the API for a file that is not JSON', async () => {
    const container = mount();
    await chooseJson(container, 'not json');

    expect(mockImportJson).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('This file is not JSON');
  });
});
