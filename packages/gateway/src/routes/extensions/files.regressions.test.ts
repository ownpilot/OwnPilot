/**
 * Extension file editor regressions (F1257, F1258): real filesystem, links and manifest spellings.
 * Mirrors the audit proofs in .temp_files/prove_F1257_ext_files_symlink_and_manifest.test.ts.
 */

import { describe, it, expect, vi, beforeAll, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Hono } from 'hono';

const st = vi.hoisted(() => ({ manifest: '', skillDir: '' }));
vi.mock('../../services/extension/accessor.js', () => ({
  getGatewayExtensionService: () => ({
    getById: (id: string) =>
      id === 'e1' ? { id: 'e1', userId: 'default', sourcePath: st.manifest } : null,
  }),
}));

import { fileRoutes } from './files.js';

let root = '';
afterAll(() => {
  try {
    fs.rmSync(root, { recursive: true, force: true });
  } catch {
    /* */
  }
});
const check = (fn: () => void) => fn();
const app = new Hono().route('/x', fileRoutes);
const call = (method: string, p: string, body?: unknown) =>
  app.request(`/x/e1/files/${p}`, {
    method,
    headers: { 'content-type': 'application/json' },
    body: body ? JSON.stringify(body) : undefined,
  });

describe('F1257/F1258 extension file editor', () => {
  let outside = '';
  beforeAll(() => {
    root = fs.mkdtempSync(path.join(os.tmpdir(), 'f1257-'));
    outside = path.join(root, 'outside');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'secret.txt'), 'TOP-SECRET');
    fs.writeFileSync(path.join(outside, 'victim.txt'), 'keep me');
    st.skillDir = path.join(root, 'skill');
    fs.mkdirSync(st.skillDir);
    st.manifest = path.join(st.skillDir, 'SKILL.md');
    fs.writeFileSync(st.manifest, '---\nname: s\ndescription: d\n---\nbody');
    fs.writeFileSync(path.join(st.skillDir, 'notes.md'), 'notes');
    fs.symlinkSync(outside, path.join(st.skillDir, 'link'), 'junction');
  });
  it('CONTROL: regular file read/write and lexical traversal behave', async () => {
    expect((await call('GET', 'notes.md')).status).toBe(200);
    expect((await call('PUT', 'new.md', { content: 'x' })).status).toBe(200);
    expect(fs.readFileSync(path.join(st.skillDir, 'new.md'), 'utf8')).toBe('x');
    expect((await call('GET', '..%2Foutside%2Fsecret.txt')).status).toBe(400);
  });
  it('F1257 read through a link out of the skill dir is refused', async () => {
    const r = await call('GET', 'link/secret.txt');
    const text = await r.text();
    check(() => {
      expect(text).not.toContain('TOP-SECRET');
      expect(r.status).toBeGreaterThanOrEqual(400);
    });
  });
  it('F1257 write through a link out of the skill dir is refused', async () => {
    const r = await call('PUT', 'link/planted.txt', { content: 'PWNED' });
    check(() => {
      expect(fs.existsSync(path.join(outside, 'planted.txt'))).toBe(false);
      expect(r.status).toBeGreaterThanOrEqual(400);
    });
  });
  it('F1257 delete through a link out of the skill dir is refused', async () => {
    const r = await call('DELETE', 'link/victim.txt');
    check(() => {
      expect(fs.existsSync(path.join(outside, 'victim.txt'))).toBe(true);
      expect(r.status).toBeGreaterThanOrEqual(400);
    });
  });
  it('F1258 the manifest cannot be deleted through an equivalent spelling', async () => {
    const r = await call('DELETE', '.%2FSKILL.md');
    check(() => {
      expect(fs.existsSync(st.manifest)).toBe(true);
      expect(r.status).toBe(400);
    });
  });
});
