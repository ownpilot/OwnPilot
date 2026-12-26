/**
 * Direct unit tests for the extracted path-security module.
 *
 * The allow/deny behavior of isPathAllowedAsync is covered end-to-end through
 * the executors in file-system.test.ts; these tests pin the building blocks —
 * especially realpathNearestExistingAncestor, whose docstring always claimed
 * "exported for unit testing" but only became exported with the extraction.
 */

import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs/promises';
import * as os from 'node:os';
import * as path from 'node:path';
import {
  realpathNearestExistingAncestor,
  isPathAllowedAsync,
  resolveFilePath,
  getWorkspaceDir,
} from './file-security.js';

let tmpDir: string;

beforeAll(async () => {
  tmpDir = await fs.mkdtemp(path.join(os.tmpdir(), 'file-security-'));
});

afterAll(async () => {
  await fs.rm(tmpDir, { recursive: true, force: true });
});

describe('the .git folder', () => {
  it.each(['.git', 'repo/.git/config', '.GIT/hooks/pre-commit', '.git./config', '.git::$DATA'])(
    'is closed to the file tools: %s',
    async (file) => {
      expect(await isPathAllowedAsync(file, tmpDir)).toBe(false);
    }
  );

  it.each(['.gitignore', '.github/ci.yml', 'repo.git/readme'])('is not %s', async (file) => {
    expect(await isPathAllowedAsync(file, tmpDir)).toBe(true);
  });
});

describe('realpathNearestExistingAncestor', () => {
  it('returns the realpath itself for an existing path', async () => {
    const real = await realpathNearestExistingAncestor(tmpDir);
    expect(real).toBe(await fs.realpath(tmpDir));
  });

  it('re-attaches non-existent trailing segments to the existing ancestor', async () => {
    const target = path.join(tmpDir, 'does-not-exist', 'leaf.txt');
    const real = await realpathNearestExistingAncestor(target);
    expect(real).toBe(path.join(await fs.realpath(tmpDir), 'does-not-exist', 'leaf.txt'));
  });

  it('resolves a symlinked ancestor for a non-existent leaf', async () => {
    const outside = await fs.mkdtemp(path.join(os.tmpdir(), 'file-security-outside-'));
    const link = path.join(tmpDir, 'link-dir');
    try {
      await fs.symlink(outside, link, 'junction');
    } catch {
      // Symlink creation can require privileges on Windows — skip silently.
      await fs.rm(outside, { recursive: true, force: true });
      return;
    }
    try {
      const real = await realpathNearestExistingAncestor(path.join(link, 'new-file.txt'));
      // The symlink must be resolved to the OUTSIDE dir — this is exactly the
      // escape isPathAllowedAsync range-checks against.
      expect(real).toBe(path.join(await fs.realpath(outside), 'new-file.txt'));
    } finally {
      await fs.rm(link, { force: true });
      await fs.rm(outside, { recursive: true, force: true });
    }
  });
});

describe('isPathAllowedAsync', () => {
  it('allows paths inside the workspace dir', async () => {
    expect(await isPathAllowedAsync(path.join(tmpDir, 'file.txt'), tmpDir)).toBe(true);
  });

  it('blocks paths outside workspace and tmp', async () => {
    // A path that exists but is in neither the workspace nor os.tmpdir().
    // tmpDir IS under os.tmpdir(), so pick a root-level path instead.
    const outside = path.parse(process.cwd()).root; // e.g. C:\ or /
    expect(await isPathAllowedAsync(path.join(outside, 'no-such-dir', 'f.txt'), tmpDir)).toBe(
      false
    );
  });

  it('blocks null bytes', async () => {
    expect(await isPathAllowedAsync(`${tmpDir}\0evil`, tmpDir)).toBe(false);
  });
});

describe('resolveFilePath / getWorkspaceDir', () => {
  it('resolves relative paths against the workspace', () => {
    expect(resolveFilePath('a/b.txt', tmpDir)).toBe(path.resolve(tmpDir, 'a/b.txt'));
  });

  it('keeps absolute paths as-is (resolved)', () => {
    const abs = path.join(tmpDir, 'x.txt');
    expect(resolveFilePath(abs, tmpDir)).toBe(path.resolve(abs));
  });

  it('getWorkspaceDir prefers the explicit override', () => {
    expect(getWorkspaceDir(tmpDir)).toBe(tmpDir);
  });
});

// ---------------------------------------------------------------------------
// Allow-list canonicalization (F1216) and dangling-symlink escapes (F1217).
// os.tmpdir() is itself an allowed root, so these tests point the temp-dir
// environment variables at a sub-directory: the scratch workspace and the
// "outside" directory then sit OUTSIDE every allowed root.
// ---------------------------------------------------------------------------
describe('allow-list canonicalization and dangling symlinks', () => {
  const TMP_VARS = ['TMPDIR', 'TMP', 'TEMP'] as const;
  const savedEnv: Record<string, string | undefined> = {};
  let base: string;
  let ws: string;
  let outside: string;
  let canLink = true;

  beforeAll(async () => {
    base = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), 'file-security-canon-')));
    const allowedTmp = path.join(base, 'allowed-tmp');
    ws = path.join(base, 'ws');
    outside = path.join(base, 'outside');
    await Promise.all([fs.mkdir(allowedTmp), fs.mkdir(ws), fs.mkdir(outside)]);
    await fs.writeFile(path.join(ws, 'f.txt'), 'x');
    for (const v of TMP_VARS) {
      savedEnv[v] = process.env[v];
      process.env[v] = allowedTmp;
    }
    try {
      await fs.symlink(path.join(outside, 'probe-target'), path.join(base, 'probe-link'), 'file');
    } catch {
      canLink = false; // symlink creation can need privileges on Windows
    }
  });

  afterAll(async () => {
    for (const v of TMP_VARS) {
      if (savedEnv[v] === undefined) delete process.env[v];
      else process.env[v] = savedEnv[v];
    }
    await fs.rm(base, { recursive: true, force: true });
  });

  it('allows a workspace that is reached through a symlink/junction', async () => {
    const link = path.join(base, 'ws-link');
    try {
      await fs.symlink(ws, link, 'junction');
    } catch {
      return;
    }
    expect(await isPathAllowedAsync(path.join(link, 'f.txt'), link)).toBe(true);
    expect(await isPathAllowedAsync(path.join(link, 'new', 'file.txt'), link)).toBe(true);
    expect(await isPathAllowedAsync(path.join(outside, 'x.txt'), link)).toBe(false);
  });

  it('allows a workspace spelled with different letter case on a case-insensitive fs', async () => {
    if (process.platform !== 'win32' && process.platform !== 'darwin') return;
    expect(await isPathAllowedAsync(path.join(ws, 'f.txt'), ws.toUpperCase())).toBe(true);
    expect(await isPathAllowedAsync(path.join(outside, 'x.txt'), ws.toUpperCase())).toBe(false);
  });

  it('denies a dangling symlink whose target lies outside the allowed roots', async () => {
    if (!canLink) return;
    await fs.symlink(path.join(outside, 'created.txt'), path.join(ws, 'dangling.txt'), 'file');
    expect(await isPathAllowedAsync(path.join(ws, 'dangling.txt'), ws)).toBe(false);
  });

  it('denies a dangling directory symlink in the middle of the path', async () => {
    if (!canLink) return;
    await fs.symlink(path.join(outside, 'no-such-dir'), path.join(ws, 'dangling-dir'), 'dir');
    expect(await isPathAllowedAsync(path.join(ws, 'dangling-dir', 'sub', 'f.txt'), ws)).toBe(false);
  });

  it('still allows a dangling symlink whose target is inside the workspace', async () => {
    if (!canLink) return;
    await fs.symlink(path.join(ws, 'later.txt'), path.join(ws, 'inside-link.txt'), 'file');
    expect(await isPathAllowedAsync(path.join(ws, 'inside-link.txt'), ws)).toBe(true);
  });

  it('fails closed on a symlink loop', async () => {
    if (!canLink) return;
    await fs.symlink(path.join(ws, 'loop-b'), path.join(ws, 'loop-a'), 'file');
    await fs.symlink(path.join(ws, 'loop-a'), path.join(ws, 'loop-b'), 'file');
    expect(await isPathAllowedAsync(path.join(ws, 'loop-a'), ws)).toBe(false);
    await expect(realpathNearestExistingAncestor(path.join(ws, 'loop-a'))).rejects.toThrow(
      /symbolic links/
    );
  });
});
