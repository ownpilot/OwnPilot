// @vitest-environment happy-dom

/** The files of a skill: list, read, change, save, and no loss of unsaved text. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { MemoryRouter, Route, Routes } from 'react-router';
import { cleanup, flushAsyncUpdates, hasText, render } from '../../test-harness';
import { SkillEditorPage } from './SkillEditorPage';

const api = vi.hoisted(() => ({
  getById: vi.fn(),
  listFiles: vi.fn(),
  readFile: vi.fn(),
  writeFile: vi.fn(),
  deleteFile: vi.fn(),
}));
vi.mock('../../api/endpoints/extensions', () => ({ extensionsApi: api }));

const toast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../../components/ToastProvider', () => ({ useToast: () => toast }));
vi.mock('../../components/icons', async () => {
  const { createIconStubs } = await import('../../test-harness');
  return createIconStubs();
});

let container: HTMLElement;
const button = (text: string) =>
  [...container.querySelectorAll('button')].find(
    (b) => b.textContent?.trim() === text || b.title === text
  );
const editor = () => container.querySelector('textarea');

async function click(text: string) {
  await act(async () => button(text)!.click());
  await flushAsyncUpdates();
}

async function type(text: string) {
  await act(async () => {
    const set = Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!;
    set.call(editor(), text);
    editor()!.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

async function mount() {
  container = render(
    <MemoryRouter initialEntries={['/skills/s1/edit']}>
      <Routes>
        <Route path="/skills/:id/edit" element={<SkillEditorPage />} />
        <Route path="/skills" element={<p>All skills</p>} />
      </Routes>
    </MemoryRouter>
  );
  await flushAsyncUpdates();
}

describe('SkillEditorPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    api.getById.mockResolvedValue({ id: 's1', name: 'My skill' });
    api.listFiles.mockResolvedValue({
      skillDir: '/skills/s1',
      manifestFile: 'SKILL.md',
      tree: [
        { path: 'SKILL.md', name: 'SKILL.md', type: 'file' },
        { path: 'run.js', name: 'run.js', type: 'file' },
      ],
    });
    api.readFile.mockImplementation(async (_id: string, path: string) => ({
      path,
      content: `text of ${path}`,
      language: 'text',
      size: 1,
    }));
    api.writeFile.mockResolvedValue({ path: 'SKILL.md', size: 1, saved: true });
  });

  afterEach(() => {
    cleanup();
    vi.unstubAllGlobals();
  });

  it('opens a file, changes it and saves it', async () => {
    await mount();
    expect(hasText(container, 'My skill')).toBe(true);
    await click('SKILL.md');
    expect(editor()!.value).toBe('text of SKILL.md');
    expect(button('Save')!.disabled).toBe(true);

    await type('new text');
    expect(hasText(container, '(unsaved)')).toBe(true);
    await click('Save');
    expect(api.writeFile).toHaveBeenCalledWith('s1', 'SKILL.md', 'new text');
    expect(hasText(container, '(unsaved)')).toBe(false);
  });

  it('keeps unsaved text unless the user gives it up', async () => {
    const confirm = vi.fn(() => false);
    vi.stubGlobal('confirm', confirm);
    await mount();
    await click('SKILL.md');
    await type('new text');
    await click('run.js');
    await click('Show the files');
    await act(async () =>
      container.querySelector<HTMLElement>('[aria-label="Back to the skills"]')!.click()
    );
    expect(confirm).toHaveBeenCalledTimes(3);
    expect(editor()!.value).toBe('new text');

    confirm.mockReturnValue(true);
    await click('run.js');
    expect(editor()!.value).toBe('text of run.js');
  });

  it('shows the preview of Markdown only', async () => {
    await mount();
    await click('SKILL.md');
    await click('Show preview');
    expect(container.textContent!.match(/text of SKILL\.md/g)!.length).toBeGreaterThan(0);
    expect(editor()!.className).toContain('hidden md:block');
    await click('run.js');
    expect(button('Hide preview')).toBeUndefined();
    expect(editor()!.className).not.toContain('hidden');
  });

  it('says that there are no files', async () => {
    api.listFiles.mockResolvedValue({ skillDir: '/s', manifestFile: 'SKILL.md', tree: [] });
    await mount();
    expect(hasText(container, 'No files found on disk.')).toBe(true);
  });

  it('survives a failing API', async () => {
    api.getById.mockRejectedValue(new Error('no'));
    api.listFiles.mockRejectedValue(new Error('no files'));
    await mount();
    expect(toast.error).toHaveBeenCalledWith('no files');
  });
});
