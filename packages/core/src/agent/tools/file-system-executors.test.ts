import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { promises as fs } from 'node:fs';
import { join, sep } from 'node:path';
import * as os from 'node:os';
import {
  editFileExecutor,
  listDirectoryExecutor,
  readFileExecutor,
  searchFilesExecutor,
} from './file-system-executors.js';

// Real-fs coverage: the agent file tools' self-protection (isOwnPilotPath)
// denies anything under the OwnPilot installation — including this repo's
// own .temp_files — so fixtures live in a test-owned os.tmpdir() workspace
// (on the default allowlist). Removed in afterAll.
const wsDir = join(os.tmpdir(), 'ownpilot-bughunt-43-test-ws');

type ExecResult = { content: string; isError?: boolean };

async function search(query: string): Promise<ExecResult> {
  return (await searchFilesExecutor({ path: 'data', query }, {
    workspaceDir: wsDir,
  } as unknown as Parameters<typeof searchFilesExecutor>[1])) as ExecResult;
}

describe('searchFilesExecutor ReDoS guard (round 43 regression)', () => {
  beforeAll(async () => {
    await fs.rm(wsDir, { recursive: true, force: true });
    await fs.mkdir(join(wsDir, 'data'), { recursive: true });
    await fs.writeFile(join(wsDir, 'data', 'hello.txt'), 'hello world\nplain line\n');
  });

  afterAll(async () => {
    await fs.rm(wsDir, { recursive: true, force: true });
  });

  it('rejects catastrophic-backtracking queries up front (bridge contract)', async () => {
    for (const q of ['(a+)+', '(a|aa)+$', '(\\w|aa)+']) {
      const r = await search(q);
      expect(r.isError, q).toBe(true);
      expect(r.content, q).toMatch(/unsafe/i);
    }
  });

  it('still performs literal and safe-regex searches (anchors)', async () => {
    const lit = await search('hello');
    expect(lit.isError).toBeFalsy();
    expect(lit.content).toContain('hello.txt');

    const rx = await search('^plain');
    expect(rx.isError).toBeFalsy();
    expect(rx.content).toContain('plain line');
  });

  it('keeps the invalid-pattern error for compile failures', async () => {
    const r = await search('(');
    expect(r.isError).toBe(true);
    expect(r.content).toMatch(/invalid/i);
  });
});

// ---------------------------------------------------------------------------
// Round regression tests (F1210 / F1211 / F1212): real fs in an os.tmpdir() workspace
// ---------------------------------------------------------------------------
const rwsDir = join(os.tmpdir(), 'ownpilot-fs-exec-regress-ws');
const rctx = { workspaceDir: rwsDir } as unknown as Parameters<typeof editFileExecutor>[1];

describe('file executors regressions', () => {
  beforeAll(async () => {
    await fs.rm(rwsDir, { recursive: true, force: true });
    await fs.mkdir(join(rwsDir, 'src', 'deep'), { recursive: true });
    for (const f of ['top.ts', 'notes.md', 'src/a.ts', 'src/b.md', 'src/deep/c.ts']) {
      await fs.writeFile(join(rwsDir, f), '');
    }
    await fs.writeFile(join(rwsDir, 'lines.txt'), 'l1\nl2\nl3\nl4\nl5');
  });

  afterAll(async () => {
    await fs.rm(rwsDir, { recursive: true, force: true });
  });

  describe('edit_file inserts newText literally (F1210)', () => {
    async function edit(original: string, newText: string, replaceAll = false): Promise<string> {
      const file = join(rwsDir, 'edit.txt');
      await fs.writeFile(file, original, 'utf-8');
      await editFileExecutor({ path: file, oldText: 'OLD', newText, replaceAll }, rctx);
      return fs.readFile(file, 'utf-8');
    }

    it('does not expand $$ in a single-occurrence edit', async () => {
      expect(await edit('echo OLD', 'pid=$$')).toBe('echo pid=$$');
    });

    it("does not expand $&, $` or $' in a single-occurrence edit", async () => {
      expect(await edit('[OLD]', "$& $` $'")).toBe("[$& $` $']");
    });

    it('stays literal on the replaceAll path too', async () => {
      expect(await edit('OLD|OLD', '$&', true)).toBe('$&|$&');
    });
  });

  describe('list_directory pattern filters entries without blocking recursion (F1211)', () => {
    async function listFiles(args: Record<string, unknown>): Promise<string[]> {
      const res = await listDirectoryExecutor({ path: rwsDir, ...args }, rctx);
      const body = JSON.parse(res.content as string) as {
        entries: Array<{ path: string; type: string }>;
      };
      return body.entries
        .filter((e) => e.type === 'file')
        .map((e) => e.path.split(sep).join('/'))
        .sort();
    }

    it('finds matching files inside directories whose own name does not match', async () => {
      expect(await listFiles({ recursive: true, pattern: '*.ts' })).toEqual([
        'src/a.ts',
        'src/deep/c.ts',
        'top.ts',
      ]);
    });

    it('keeps the flat pattern behaviour', async () => {
      expect(await listFiles({ pattern: '*.ts' })).toEqual(['top.ts']);
    });
  });

  describe('read_file clamps non-positive startLine (F1212)', () => {
    async function read(args: Record<string, unknown>) {
      const res = await readFileExecutor({ path: join(rwsDir, 'lines.txt'), ...args }, rctx);
      return JSON.parse(res.content as string) as { content: string; lines: { start: number } };
    }

    it('treats startLine 0 and negatives as line 1', async () => {
      expect((await read({ startLine: 0, endLine: 2 })).content).toBe('l1\nl2');
      expect((await read({ startLine: -3, endLine: 1 })).content).toBe('l1');
      expect((await read({ startLine: 0 })).lines.start).toBe(1);
    });

    it('leaves valid ranges unchanged', async () => {
      expect((await read({ startLine: 2, endLine: 3 })).content).toBe('l2\nl3');
    });
  });
});
