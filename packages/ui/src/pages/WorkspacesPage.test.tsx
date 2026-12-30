// @vitest-environment happy-dom

/**
 * WorkspacesPage smoke test + regressions.
 *
 * Mounts on the Workspaces tab, fires its data calls, renders populated and
 * empty states, survives a failing load. Regressions: per-file Download encodes
 * the path so `#`, `?`, `%xx` names reach the gateway unchanged (F1042); an
 * older file-listing response must not overwrite a newer workspace/folder view
 * (F1043).
 */

import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, hasText, render } from '../test-harness';
import type { FileWorkspaceInfo, WorkspaceFile } from '../api';
import { WorkspacesPage } from './WorkspacesPage';

const mockList = vi.fn();
const mockFiles = vi.fn();

vi.mock('../api', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api')>();
  return {
    ...actual,
    fileWorkspacesApi: {
      ...actual.fileWorkspacesApi,
      list: (...a: unknown[]) => mockList(...a),
      files: (...a: unknown[]) => mockFiles(...a),
    },
  };
});

vi.mock('../hooks/useSkipHome', () => ({
  useSkipHome: () => ({ skipHome: false, onSkipHomeChange: () => {} }),
}));

const mockToast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../components/ToastProvider', () => ({ useToast: () => mockToast }));

vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

// ─── Fixtures (GET /file-workspaces, GET /file-workspaces/:id/files) ────────

function ws(id: string, name: string): FileWorkspaceInfo {
  return {
    id,
    name,
    path: `/data/workspaces/${id}`,
    createdAt: '2026-10-01T00:00:00Z',
    updatedAt: '2026-10-01T00:00:00Z',
    sessionId: `session-${id}`,
    fileCount: 1,
    size: 128,
  };
}
function file(path: string, isDirectory = false): WorkspaceFile {
  return {
    name: path.split('/').pop()!,
    relativePath: path,
    isDirectory,
    size: 1,
    modifiedAt: '2026-10-01T00:00:00Z',
  };
}
const listing = (path: string, files: WorkspaceFile[]) => ({ path, files, count: files.length });

type Listing = ReturnType<typeof listing>;
function deferred() {
  let resolve!: (v: Listing) => void;
  const promise = new Promise<Listing>((r) => (resolve = r));
  return { promise, resolve };
}

function mount(entry = '/?tab=workspaces') {
  return render(
    <MemoryRouter initialEntries={[entry]}>
      <WorkspacesPage />
    </MemoryRouter>
  );
}
const row = (c: HTMLElement, name: string) =>
  Array.from(c.querySelectorAll<HTMLElement>('div.group')).find((d) =>
    d.textContent?.includes(name)
  )!;

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('WorkspacesPage', () => {
  it('mounts, loads workspaces and shows the stats bar', async () => {
    mockList.mockReset().mockResolvedValue({ workspaces: [ws('ws-a', 'Alpha')], count: 1 });
    const c = mount();
    await flushAsyncUpdates();
    expect(mockList).toHaveBeenCalledTimes(1);
    expect(hasText(c, 'Alpha')).toBe(true);
    expect(hasText(c, 'Total Size:')).toBe(true);
    expect(hasText(c, 'Select a Workspace')).toBe(true);
  });

  it('renders the empty state', async () => {
    mockList.mockReset().mockResolvedValue({ workspaces: [], count: 0 });
    const c = mount();
    await flushAsyncUpdates();
    expect(hasText(c, 'No workspaces yet')).toBe(true);
  });

  it('survives a failing load', async () => {
    mockList.mockReset().mockRejectedValue(new Error('boom'));
    const c = mount();
    await flushAsyncUpdates();
    expect(hasText(c, 'Failed to load workspaces')).toBe(true);
    expect(hasText(c, 'boom')).toBe(true);
  });

  it('auto-selects the workspace from ?id= and lists its files', async () => {
    mockList.mockReset().mockResolvedValue({ workspaces: [ws('ws-a', 'Alpha')], count: 1 });
    mockFiles.mockReset().mockResolvedValue(listing('', [file('report.txt')]));
    const c = mount('/?tab=workspaces&id=ws-a');
    await flushAsyncUpdates();
    await flushAsyncUpdates();
    expect(mockFiles).toHaveBeenCalledWith('ws-a', undefined);
    expect(hasText(c, 'report.txt')).toBe(true);
  });

  it('goes back to the list, which a phone shows instead of the files', async () => {
    mockList.mockReset().mockResolvedValue({ workspaces: [ws('ws-a', 'Alpha')], count: 1 });
    mockFiles.mockReset().mockResolvedValue(listing('', [file('report.txt')]));
    const c = mount();
    await flushAsyncUpdates();
    await act(async () => row(c, 'Alpha').click());
    const list = row(c, 'Alpha').parentElement!.parentElement!;
    expect(list.classList.contains('hidden')).toBe(true);
    const back = c.querySelector<HTMLButtonElement>('[aria-label="Back to the workspaces"]')!;
    act(() => back.click());
    expect(list.classList.contains('hidden')).toBe(false);
    expect(hasText(c, 'Select a Workspace')).toBe(true);
  });

  it('per-file download encodes the path (F1042)', async () => {
    const fetchSpy = vi.fn(async () => new Response(new Blob(['x']), { status: 200 }));
    vi.stubGlobal('fetch', fetchSpy);
    (window.URL as unknown as { createObjectURL: unknown }).createObjectURL = () => 'blob:x';
    (window.URL as unknown as { revokeObjectURL: unknown }).revokeObjectURL = () => {};
    mockList.mockReset().mockResolvedValue({ workspaces: [ws('ws-a', 'Alpha')], count: 1 });
    mockFiles
      .mockReset()
      .mockResolvedValue(listing('', [file('notes#1.md'), file('sub dir/faq?.md')]));
    const c = mount('/?tab=workspaces&id=ws-a');
    await flushAsyncUpdates();
    await flushAsyncUpdates();
    for (const b of Array.from(
      c.querySelectorAll<HTMLButtonElement>('button[title="Download file"]')
    )) {
      await act(async () => b.click());
    }
    await flushAsyncUpdates();
    expect(fetchSpy.mock.calls.map((call) => (call as unknown[])[0])).toEqual([
      '/api/v1/file-workspaces/ws-a/file/notes%231.md?download=true',
      '/api/v1/file-workspaces/ws-a/file/sub%20dir/faq%3F.md?download=true',
    ]);
  });

  describe('stale file listings (F1043)', () => {
    it('an older workspace listing resolving last does not replace the newer one', async () => {
      mockList.mockReset().mockResolvedValue({
        workspaces: [ws('ws-a', 'Alpha'), ws('ws-b', 'Beta')],
        count: 2,
      });
      const dA = deferred();
      const dB = deferred();
      mockFiles
        .mockReset()
        .mockImplementation((id: string) => (id === 'ws-a' ? dA.promise : dB.promise));
      const c = mount();
      await flushAsyncUpdates();
      act(() => row(c, 'Alpha').click());
      act(() => row(c, 'Beta').click());
      await act(async () => dB.resolve(listing('', [file('beta-only.txt')])));
      await act(async () => dA.resolve(listing('', [file('alpha-only.txt')])));
      await flushAsyncUpdates();
      expect(hasText(c, 'beta-only.txt')).toBe(true);
      expect(hasText(c, 'alpha-only.txt')).toBe(false);
    });

    it('a slow sub-folder listing does not override a later Root breadcrumb click', async () => {
      mockList.mockReset().mockResolvedValue({ workspaces: [ws('ws-a', 'Alpha')], count: 1 });
      const dSub = deferred();
      const dRoot = deferred();
      let rootCalls = 0;
      mockFiles.mockReset().mockImplementation((_id: string, path?: string) => {
        if (path === 'a') return Promise.resolve(listing('a', [file('a/b', true)]));
        if (path === 'a/b') return dSub.promise;
        rootCalls++;
        return rootCalls === 1
          ? Promise.resolve(listing('', [file('a', true), file('root.txt')]))
          : dRoot.promise;
      });
      const c = mount('/?tab=workspaces&id=ws-a');
      await flushAsyncUpdates();
      await flushAsyncUpdates();
      const folderBtn = () =>
        Array.from(c.querySelectorAll<HTMLButtonElement>('.space-y-1 button')).find((b) =>
          b.querySelector('[data-testid="icon-FolderOpen"]')
        )!;
      const rootCrumb = () =>
        Array.from(c.querySelectorAll<HTMLButtonElement>('button')).find(
          (b) => b.className.includes('hover:underline') && b.textContent === 'Root'
        )!;
      act(() => folderBtn().click()); // open "a"
      await flushAsyncUpdates();
      act(() => folderBtn().click()); // open "a/b" (pending)
      act(() => rootCrumb().click()); // back to Root (pending)
      await act(async () => dRoot.resolve(listing('', [file('a', true), file('root.txt')])));
      await act(async () => dSub.resolve(listing('a/b', [file('a/b/deep.txt')])));
      await flushAsyncUpdates();
      expect(hasText(c, 'root.txt')).toBe(true);
      expect(hasText(c, 'deep.txt')).toBe(false);
    });
  });
});
