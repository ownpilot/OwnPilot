// @vitest-environment happy-dom

/** The page itself, with the admin key and the operations, is in SystemPage.test.tsx. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import { DatabaseTabContent } from './DatabaseTabContent';

const mockExportJson = vi.fn();
const saveFile = vi.hoisted(() => vi.fn());

vi.mock('../utils/database-operations', () => ({ saveFile }));
const toast = { success: vi.fn(), error: vi.fn() };

vi.mock('../components/ToastProvider', () => ({ useToast: () => toast }));

vi.mock('../api', async (importOriginal) => {
  const orig = await importOriginal<Record<string, unknown>>();
  return {
    ...orig,
    systemApi: {
      ...(orig.systemApi as Record<string, unknown>),
      exportJson: (...a: unknown[]) => mockExportJson(...a),
    },
  };
});
vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

const exportFile = { version: '1.0', tables: { notes: [{ id: 'n1' }] } };
const onImportJson = vi.fn();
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
      onAdminKeySubmit={noop}
      onRefresh={noop}
      onImportJson={onImportJson}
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

  it('hands over the content of the chosen file', async () => {
    await chooseJson(mount(), JSON.stringify(exportFile));
    expect(onImportJson).toHaveBeenCalledWith(exportFile);
  });

  it('saves an export as the server sent it, and says when it fails', async () => {
    const container = mount();
    const button = [...container.querySelectorAll('button')].find((b) =>
      b.textContent?.includes('Export JSON')
    )!;
    const file = new Blob(['{}']);
    mockExportJson.mockResolvedValueOnce(file).mockRejectedValueOnce(new Error('No key'));
    await act(async () => button.click());
    expect(mockExportJson).toHaveBeenCalledWith(undefined, 'admin-key');
    expect(saveFile).toHaveBeenCalledWith(file, expect.stringMatching(/^ownpilot-export-.*json$/));
    await act(async () => button.click());
    expect(toast.error).toHaveBeenCalledWith('No key');
  });

  it('does not call the API for a file that is not JSON', async () => {
    const container = mount();
    await chooseJson(container, 'not json');

    expect(onImportJson).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledWith('This file is not JSON');
  });
});
