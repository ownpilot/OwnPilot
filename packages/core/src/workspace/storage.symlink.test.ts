/**
 * Real-filesystem tests for IsolatedStorage symlink containment.
 *
 * Kept separate from storage.test.ts, which globally mocks node:fs.
 *
 * Regression (2026-10 round 58, F580): containment was purely lexical. The
 * workspace is mounted read-write into the user's container, so code running
 * there can plant a symlink / junction that the HOST fs followed out of the
 * workspace: readFile returned host files, writeFile created host files and
 * deleteFile removed them. Every operation now refuses to go through a link
 * at any path component, and listings never descend into or stat through one.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { mkdtemp, rm, mkdir, writeFile, readFile, access, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { IsolatedStorage, StorageSecurityError } from './storage.js';

const USER = 'local/ws1';
const LINK_TYPE = process.platform === 'win32' ? 'junction' : 'dir';
const exists = (p: string) =>
  access(p).then(
    () => true,
    () => false
  );

describe('IsolatedStorage symlink containment (real fs)', () => {
  let root: string;
  let outside: string;
  let storage: IsolatedStorage;

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), 'ownpilot-storage-symlink-'));
    outside = join(root, 'outside');
    await mkdir(outside, { recursive: true });
    await writeFile(join(outside, 'secret.txt'), 'HOST-SECRET');
    await writeFile(join(outside, 'victim.txt'), 'victim');

    storage = new IsolatedStorage(join(root, 'base'), 1);
    const ws = await storage.createUserStorage(USER);
    await storage.writeFile(USER, 'projects/ok.txt', 'in-workspace');
    // What code inside the container can do to its rw-mounted /workspace.
    await symlink(outside, join(ws, 'escape'), LINK_TYPE);
    await symlink(outside, join(ws, 'projects', 'inner'), LINK_TYPE);
  });

  afterAll(async () => {
    await rm(root, { recursive: true, force: true });
  });

  it('refuses to read through a planted link', async () => {
    await expect(storage.readFile(USER, 'escape/secret.txt')).rejects.toThrow(StorageSecurityError);
    await expect(storage.readBinaryFile(USER, 'projects/inner/secret.txt')).rejects.toThrow(
      StorageSecurityError
    );
    expect(await storage.fileExists(USER, 'escape/secret.txt')).toBe(false);
  });

  it('refuses to write or create directories through a planted link', async () => {
    await expect(storage.writeFile(USER, 'escape/pwned.txt', 'x')).rejects.toThrow(
      StorageSecurityError
    );
    await expect(storage.writeFile(USER, 'projects/inner/new/x.txt', 'x')).rejects.toThrow(
      StorageSecurityError
    );
    await expect(storage.createDirectory(USER, 'escape/d')).rejects.toThrow(StorageSecurityError);
    expect(await exists(join(outside, 'pwned.txt'))).toBe(false);
    expect(await exists(join(outside, 'new'))).toBe(false);
  });

  it('refuses to delete, copy or move through a planted link', async () => {
    await expect(storage.deleteFile(USER, 'escape/victim.txt')).rejects.toThrow(
      StorageSecurityError
    );
    await expect(storage.copyFile(USER, 'escape/secret.txt', 'uploads/c.txt')).rejects.toThrow(
      StorageSecurityError
    );
    await expect(storage.moveFile(USER, 'projects/ok.txt', 'escape/moved.txt')).rejects.toThrow(
      StorageSecurityError
    );
    expect(await readFile(join(outside, 'victim.txt'), 'utf-8')).toBe('victim');
    expect(await storage.readFile(USER, 'projects/ok.txt')).toBe('in-workspace');
  });

  it('lists a link as an entry but never its target contents', async () => {
    await expect(storage.listFiles(USER, 'escape')).rejects.toThrow(StorageSecurityError);
    const paths = (await storage.listFiles(USER, '.', true)).map((f) => f.path);
    expect(paths).toContain('escape');
    expect(paths.some((p) => p.endsWith('secret.txt') || p.endsWith('victim.txt'))).toBe(false);
  });

  it('keeps normal nested operations working', async () => {
    await storage.writeFile(USER, 'projects/a/b/c.txt', 'deep');
    await storage.copyFile(USER, 'projects/a/b/c.txt', 'uploads/sub/c2.txt');
    expect(await storage.readFile(USER, 'uploads/sub/c2.txt')).toBe('deep');
    await storage.deleteFile(USER, 'projects/a');
    expect(await storage.fileExists(USER, 'projects/a/b/c.txt')).toBe(false);
  });
});
