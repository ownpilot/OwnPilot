// @vitest-environment happy-dom

/**
 * With the real client and a server that reads what the gateway reads: a file is JSON with its
 * `content`. The panel sent the bare text, and asked for a folder address that does not exist.
 */

import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, render } from '../../test-harness';
import { FileBrowser, FileEditorModal } from './FileBrowser';

const toast = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock('../../components/ToastProvider', () => ({ useToast: () => toast }));

const files = new Map<string, string>();
const server = vi.fn(async (url: string, init?: RequestInit) => {
  const { pathname } = new URL(url, 'http://localhost');
  const path = /^\/api\/v1\/file-workspaces\/ws1\/file\/(.+)$/.exec(pathname)?.[1];
  const isJson = new Headers(init?.headers).get('content-type') === 'application/json';
  if (!path || init?.method !== 'PUT' || !isJson) {
    return Response.json({ success: false, error: { code: 'X', message: 'no' } }, { status: 400 });
  }
  files.set(decodeURIComponent(path), JSON.parse(init.body as string).content);
  return Response.json({ success: true, data: { written: true } });
});

const press = async (container: HTMLElement, label: string) => {
  const button = [...container.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === label || b.title === label
  );
  if (!button) throw new Error(`no button ${label}`);
  await act(async () => button.click());
  await flushAsyncUpdates();
};

const type = (field: HTMLInputElement | HTMLTextAreaElement, value: string) =>
  act(async () => {
    Object.getOwnPropertyDescriptor(Object.getPrototypeOf(field), 'value')!.set!.call(field, value);
    field.dispatchEvent(new Event('input', { bubbles: true }));
  });

describe('the files of a claw', () => {
  const onFileCreated = vi.fn();
  const mount = () =>
    render(
      <FileBrowser
        workspaceId="ws1"
        currentPath="output"
        files={[]}
        isLoading={false}
        onNavigate={() => {}}
        onOpenFile={() => {}}
        onRefresh={() => {}}
        onFileCreated={onFileCreated}
      />
    );

  beforeEach(() => {
    files.clear();
    vi.clearAllMocks();
    vi.stubGlobal('fetch', server);
  });
  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('can be added', async () => {
    const container = mount();
    await press(container, 'File');
    await type(
      container.querySelector('input[placeholder*="ile"]:not([placeholder^="Filter"])')!,
      'c# notes.md'
    );
    await type(container.querySelector('textarea')!, 'hello');
    await press(container, 'Create');
    expect(toast.error).not.toHaveBeenCalled();
    expect([...files]).toEqual([['output/c# notes.md', 'hello']]);
    expect(onFileCreated).toHaveBeenCalled();
  });

  it('can be in a new folder', async () => {
    const container = mount();
    await press(container, 'Folder');
    await type(container.querySelector('input[placeholder="folder-name"]')!, 'reports');
    await press(container, 'Create Folder');
    expect([...files.keys()]).toEqual(['output/reports/.gitkeep']);
    expect(toast.success).toHaveBeenCalledWith('Created reports/');
  });

  it('can be edited', async () => {
    const onSaved = vi.fn();
    const container = render(
      <FileEditorModal
        workspaceId="ws1"
        filePath="a.md"
        content="old"
        onClose={() => {}}
        onSaved={onSaved}
      />
    );
    await press(container, 'Edit');
    await type(container.querySelector('textarea')!, 'new');
    await press(container, 'Save');
    expect(files.get('a.md')).toBe('new');
    expect(onSaved).toHaveBeenCalled();
  });
});
