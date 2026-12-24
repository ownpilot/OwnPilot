/**
 * Extension ZIP upload regressions (F1259-F1261).
 * Mirrors the audit proofs in .temp_files/prove_F1259_ext_upload_zip.test.ts.
 */

import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { Hono } from 'hono';

const st = vi.hoisted(() => ({
  root: '',
  entries: [] as unknown[],
  install: undefined as unknown,
}));
vi.mock('../../ws/server.js', () => ({ wsGateway: { broadcast: vi.fn() } }));
vi.mock('../../paths/index.js', () => ({ getDataDirectoryInfo: () => ({ root: st.root }) }));
vi.mock('../../services/extension/scanner.js', () => ({ getAllScanDirectories: () => [] }));
vi.mock('../../services/extension/accessor.js', () => ({
  getExtensionManifestSecurity: () => ({}),
  getGatewayExtensionService: () => ({
    install: vi.fn(async () => ({ id: 'ext-new', manifest: {} })),
  }),
}));
vi.mock('adm-zip', () => ({
  default: function () {
    return { getEntries: () => st.entries };
  },
}));

import { installRoutes } from './install.js';

const roots: string[] = [];
afterAll(() => {
  for (const r of roots) fs.rmSync(r, { recursive: true, force: true });
});
const check = (fn: () => void) => fn();
const app = new Hono().route('/ext', installRoutes);
const zipBytes = Buffer.concat([Buffer.from([0x50, 0x4b, 0x03, 0x04]), Buffer.alloc(32)]);
function upload() {
  const form = new FormData();
  form.append('file', new File([zipBytes], 'pkg.zip'));
  return app.request('/ext/upload', { method: 'POST', body: form });
}
const entry = (name: string, extra: Record<string, unknown> = {}) => ({
  entryName: name,
  isDirectory: false,
  header: {},
  getData: vi.fn(() => Buffer.from('---\nname: x\ndescription: d\n---\nbody')),
  ...extra,
});
const leftovers = () =>
  fs.readdirSync(path.join(st.root, 'extensions')).filter((n) => n.startsWith('upload-'));

describe('F1259-F1261 ZIP upload', () => {
  beforeEach(() => {
    st.root = fs.mkdtempSync(path.join(os.tmpdir(), 'f1259-'));
    roots.push(st.root);
  });
  it('CONTROL: a ZIP with a manifest installs (201) and keeps its directory', async () => {
    st.entries = [entry('SKILL.md')];
    const r = await upload();
    expect(r.status).toBe(201);
    expect(leftovers().length).toBe(1);
  });
  it('F1259 a ZIP without a manifest is rejected and leaves nothing behind', async () => {
    st.entries = [entry('README.txt')];
    const r = await upload();
    expect(r.status).toBe(400);
    check(() => expect(leftovers()).toEqual([]));
  });
  it('F1260 a symlink entry (mode 0o120777) is rejected', async () => {
    st.entries = [
      entry('link', { header: { externalFileAttribute: (0o120777 << 16) >>> 0 } }),
      entry('SKILL.md'),
    ];
    const r = await upload();
    const text = await r.text();
    check(() => {
      expect(r.status).toBe(400);
      expect(text).toContain('symbolic');
    });
  });
  it('F1261 an entry declaring a huge uncompressed size is rejected before decompression', async () => {
    const big = entry('big.bin', { header: { size: 2 * 1024 * 1024 * 1024 } });
    st.entries = [big, entry('SKILL.md')];
    const r = await upload();
    check(() => {
      expect(r.status).toBe(400);
      expect(big.getData).not.toHaveBeenCalled();
    });
  });
});
