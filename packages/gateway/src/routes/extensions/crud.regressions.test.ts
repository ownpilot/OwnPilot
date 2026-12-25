/**
 * Extension PATCH regressions (F1262, F1263).
 * Mirrors the audit proofs in .temp_files/prove_F1262_ext_patch_permissions.test.ts.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';

const events = vi.hoisted(() => ({ emit: vi.fn() }));
const m = vi.hoisted(() => {
  const record = {
    id: 'e1',
    userId: 'default',
    name: 'Old',
    description: 'd',
    version: '1.0.0',
    category: 'other',
    format: 'ownpilot',
    manifest: { id: 'e1', name: 'Old', version: '1.0.0', description: 'd', tools: [] },
    status: 'enabled',
    settings: {},
    grantedPermissions: ['network', 'memories'],
    toolCount: 0,
    triggerCount: 0,
  };
  return { record, upsert: vi.fn(async () => record) };
});
vi.mock('@ownpilot/core/events', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return { ...actual, getEventSystem: () => ({ emit: events.emit }) };
});
vi.mock('../../ws/server.js', () => ({ wsGateway: { broadcast: vi.fn() } }));
vi.mock('../../db/repositories/extensions.js', () => ({
  extensionsRepo: { getById: () => m.record, upsert: m.upsert },
}));
vi.mock('../../services/extension/accessor.js', () => ({
  getExtensionManifestSecurity: () => ({}),
  getGatewayExtensionService: () => ({
    getById: () => m.record,
    installFromManifest: async () => ({ id: 'ext-1', manifest: {} }),
  }),
}));

import { crudRoutes } from './crud.js';

const check = (fn: () => void) => fn();
const app = new Hono().route('/x', crudRoutes);
const patch = (body: unknown) =>
  app.request('/x/e1', {
    method: 'PATCH',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(body),
  });

describe('F1262/F1263 PATCH /:id', () => {
  beforeEach(() => m.upsert.mockClear());
  it('CONTROL: rename reaches upsert with the new name', async () => {
    const r = await patch({ name: 'New' });
    expect(r.status).toBe(200);
    expect((m.upsert.mock.calls[0] as unknown[])[0]).toMatchObject({
      name: 'New',
      status: 'enabled',
    });
  });
  it('F1262 rename keeps the granted permissions', async () => {
    await patch({ name: 'Renamed' });
    const arg = (m.upsert.mock.calls[0] as unknown[])[0] as { grantedPermissions?: string[] };
    check(() => expect(arg.grantedPermissions).toEqual(['network', 'memories']));
  });
  it('F1263 blank name / version are rejected without writing', async () => {
    const a = await patch({ name: '   ' });
    const b = await patch({ version: '' });
    check(() => {
      expect(a.status).toBe(400);
      expect(b.status).toBe(400);
      expect(m.upsert).not.toHaveBeenCalled();
    });
  });
});

describe('F1268 inline manifest install is audited', () => {
  it('emits audit.extension.installed with source manifest', async () => {
    events.emit.mockClear();
    const r = await app.request('/x', {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ manifest: { id: 'a' } }),
    });
    expect(r.status).toBe(201);
    expect(events.emit).toHaveBeenCalledWith(
      'audit.extension.installed',
      'extensions',
      expect.objectContaining({ extensionId: 'ext-1', source: 'manifest' })
    );
  });
});
