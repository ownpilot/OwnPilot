/**
 * Database Backup Routes Tests
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Hono } from 'hono';
import { EventEmitter } from 'events';
import { readFileSync } from 'node:fs';
import { sep } from 'path';

// Mocks
const mockSpawn = vi.fn();
const mockExistsSync = vi.fn();
const mockUnlinkSync = vi.fn();
const COMPLETE = '-- a dump\n--\n-- PostgreSQL database dump complete\n--\n\n\\unrestrict x\n';
let backupText = COMPLETE;

vi.mock('child_process', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    spawn: (...args: unknown[]) => mockSpawn(...args),
  };
});

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    existsSync: (...args: unknown[]) => mockExistsSync(...args),
    unlinkSync: (...args: unknown[]) => mockUnlinkSync(...args),
    statSync: () => ({ size: backupText.length }),
    openSync: () => 1,
    closeSync: () => {},
    readSync: (_file: number, into: Buffer, offset: number, length: number, position: number) =>
      into.write(backupText.slice(position, position + length), offset),
  };
});

const mockGetDatabaseConfig = vi.fn();
vi.mock('../../db/adapters/types.js', () => ({
  getDatabaseConfig: () => mockGetDatabaseConfig(),
}));

const mockIsConnected = vi.fn();
const mockGetAdapterSync = vi.fn();
vi.mock('../../db/adapters/index.js', () => ({
  getAdapterSync: () => mockGetAdapterSync(),
  getAdapter: () => Promise.resolve(mockGetAdapterSync()),
}));

const mockGetBackupDir = vi.fn();
let testOperationStatus = { isRunning: false } as Record<string, unknown>;
const mockSetOperationStatus = vi.fn((status: Record<string, unknown>) => {
  Object.assign(testOperationStatus, status);
});

vi.mock('./shared.js', () => ({
  get operationStatus() {
    return testOperationStatus;
  },
  setOperationStatus: (...args: unknown[]) =>
    mockSetOperationStatus(...(args as [Record<string, unknown>])),
  getBackupDir: () => mockGetBackupDir(),
}));

const mockFindBinary = vi.fn();
vi.mock('../../utils/find-binary.js', () => ({
  findBinary: (name: string) => mockFindBinary(name),
}));

const mockInitializeSchema = vi.fn();
vi.mock('../../db/schema/index.js', () => ({
  initializeSchema: () => mockInitializeSchema(),
}));

import { backupRoutes } from './backup.js';

function createApp() {
  const app = new Hono();
  app.route('/db', backupRoutes);
  return app;
}

function createMockProcess() {
  const proc = new EventEmitter() as EventEmitter & { stdout: EventEmitter; stderr: EventEmitter };
  proc.stdout = new EventEmitter();
  proc.stderr = new EventEmitter();
  return proc;
}

describe('Backup Routes', () => {
  let app: Hono;

  beforeEach(() => {
    vi.clearAllMocks();
    app = createApp();
    testOperationStatus = { isRunning: false };
    backupText = COMPLETE;
    mockGetDatabaseConfig.mockReturnValue({
      postgresHost: 'localhost',
      postgresPort: 5432,
      postgresUser: 'testuser',
      postgresDatabase: 'testdb',
      postgresPassword: 'testpass',
    });
    mockGetAdapterSync.mockReturnValue({ isConnected: mockIsConnected });
    mockIsConnected.mockReturnValue(true);
    mockGetBackupDir.mockReturnValue('/tmp/backups');
    mockFindBinary.mockImplementation((name: string) => name);
    mockInitializeSchema.mockResolvedValue(undefined);
  });

  describe('POST /db/backup', () => {
    it('returns 409 when operation is already running', async () => {
      testOperationStatus = { isRunning: true, operation: 'backup' };
      const res = await app.request('/db/backup', { method: 'POST' });
      expect(res.status).toBe(409);
      const json = await res.json();
      expect(json.error.code).toBe('OPERATION_IN_PROGRESS');
    });

    it('returns 400 when postgres is not connected', async () => {
      mockIsConnected.mockReturnValue(false);
      const res = await app.request('/db/backup', { method: 'POST' });
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error.code).toBe('POSTGRES_NOT_CONNECTED');
    });

    it('returns 400 when adapter throws', async () => {
      mockGetAdapterSync.mockImplementation(() => {
        throw new Error('No adapter');
      });
      const res = await app.request('/db/backup', { method: 'POST' });
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error.code).toBe('POSTGRES_NOT_CONNECTED');
    });

    it('starts backup with default sql format', async () => {
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc);
      const res = await app.request('/db/backup', { method: 'POST' });
      expect(res.status).toBe(202);
      const json = await res.json();
      expect(json.data.message).toBe('Backup started');
      expect(json.data.format).toBe('sql');
      expect(json.data.filename).toMatch(/backup-.*.sql/);
      expect(mockSpawn).toHaveBeenCalledWith(
        'pg_dump',
        expect.arrayContaining(['-Fp']),
        expect.any(Object)
      );
    });

    it('starts backup with custom format', async () => {
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc);
      const res = await app.request('/db/backup', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ format: 'custom' }),
      });
      expect(res.status).toBe(202);
      const json = await res.json();
      expect(json.data.format).toBe('custom');
      expect(json.data.filename).toMatch(/backup-.*.dump/);
      expect(mockSpawn).toHaveBeenCalledWith(
        'pg_dump',
        expect.arrayContaining(['-Fc']),
        expect.any(Object)
      );
    });

    it('handles stdout data from backup process', async () => {
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc);
      await app.request('/db/backup', { method: 'POST' });
      proc.stdout.emit('data', Buffer.from('Processing tables...'));
      expect(testOperationStatus.output).toContain('Processing tables...');
    });

    it('handles stderr data from backup process', async () => {
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc);
      await app.request('/db/backup', { method: 'POST' });
      proc.stderr.emit('data', Buffer.from('Warning: something'));
      expect(testOperationStatus.output).toContain('Warning: something');
    });

    it('ignores empty stdout/stderr lines', async () => {
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc);
      await app.request('/db/backup', { method: 'POST' });
      proc.stdout.emit('data', Buffer.from('  '));
      proc.stderr.emit('data', Buffer.from('\n'));
      expect(testOperationStatus.output).toHaveLength(0);
    });

    it('handles close with success code 0', async () => {
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc);
      await app.request('/db/backup', { method: 'POST' });
      proc.emit('close', 0);
      expect(testOperationStatus.isRunning).toBe(false);
      expect(testOperationStatus.lastResult).toBe('success');
    });

    it('handles close with failure code', async () => {
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc);
      await app.request('/db/backup', { method: 'POST' });
      proc.emit('close', 1);
      expect(testOperationStatus.isRunning).toBe(false);
      expect(testOperationStatus.lastResult).toBe('failure');
      expect(testOperationStatus.lastError).toContain('code 1');
    });

    it('handles process error event', async () => {
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc);
      await app.request('/db/backup', { method: 'POST' });
      proc.emit('error', new Error('ENOENT: pg_dump not found'));
      expect(testOperationStatus.isRunning).toBe(false);
      expect(testOperationStatus.lastResult).toBe('failure');
      expect(testOperationStatus.lastError).toContain('pg_dump not found');
    });

    it('connects as the gateway does, and gives pg_dump no other secret', async () => {
      vi.stubEnv('OPENAI_API_KEY', 'sk-secret');
      mockSpawn.mockReturnValue(createMockProcess());
      await app.request('/db/backup', { method: 'POST' });
      vi.unstubAllEnvs();
      const { env } = mockSpawn.mock.calls[0][2] as { env: Record<string, string> };
      expect(env).toMatchObject({
        PGHOST: 'localhost',
        PGPORT: '5432',
        PGUSER: 'testuser',
        PGDATABASE: 'testdb',
        PGPASSWORD: 'testpass',
      });
      expect(JSON.stringify(env)).not.toContain('sk-secret');
    });

    it('says that pg_dump is missing, and does not block the next operation', async () => {
      mockFindBinary.mockReturnValue(null);
      const res = await app.request('/db/backup', { method: 'POST' });
      expect(res.status).toBe(503);
      expect((await res.json()).error.message).toContain('pg_dump is not installed');
      expect(testOperationStatus.isRunning).toBe(false);
      expect(mockSpawn).not.toHaveBeenCalled();
    });

    it('removes the file of a backup that failed', async () => {
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc);
      const res = await app.request('/db/backup', { method: 'POST' });
      proc.emit('close', 1);
      const { filename } = (await res.json()).data;
      expect(mockUnlinkSync).toHaveBeenCalledWith(expect.stringContaining(filename));
    });

    it('calls setOperationStatus with isRunning: true and operation backup at start', async () => {
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc);
      await app.request('/db/backup', { method: 'POST' });
      expect(mockSetOperationStatus).toHaveBeenCalledWith(
        expect.objectContaining({ isRunning: true, operation: 'backup' })
      );
    });
  });

  // ---------------------------------------------------------------------------
  // POST /db/restore
  // ---------------------------------------------------------------------------
  describe('POST /db/restore', () => {
    it('returns 409 when operation is already running', async () => {
      testOperationStatus = { isRunning: true, operation: 'restore' };
      const res = await app.request('/db/restore', { method: 'POST' });
      expect(res.status).toBe(409);
      const json = await res.json();
      expect(json.error.code).toBe('OPERATION_IN_PROGRESS');
      expect(json.error.message).toContain('restore');
    });

    it('returns 400 when filename is missing from body', async () => {
      const res = await app.request('/db/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({}),
      });
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error.code).toBe('MISSING_FILENAME');
    });

    it('returns 400 when body is not valid JSON (filename defaults to empty)', async () => {
      const res = await app.request('/db/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: 'not-json',
      });
      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error.code).toBe('MISSING_FILENAME');
    });

    it('returns 404 when backup file does not exist', async () => {
      mockExistsSync.mockReturnValue(false);
      const res = await app.request('/db/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: 'backup-2026.sql' }),
      });
      expect(res.status).toBe(404);
      const json = await res.json();
      expect(json.error.code).toBe('BACKUP_NOT_FOUND');
    });

    it('starts restore with psql for .sql files and returns 202', async () => {
      mockExistsSync.mockReturnValue(true);
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc);

      const res = await app.request('/db/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: 'backup-2026.sql' }),
      });
      expect(res.status).toBe(202);
      const json = await res.json();
      expect(json.data.message).toBe('Restore started');
      expect(json.data.filename).toBe('backup-2026.sql');
      expect(mockSpawn).toHaveBeenCalledWith('psql', expect.any(Array), expect.any(Object));
    });

    it('restores everything or nothing, also where the tables are already there', async () => {
      mockExistsSync.mockReturnValue(true);
      mockSpawn.mockReturnValue(createMockProcess());
      await app.request('/db/restore', {
        method: 'POST',
        body: JSON.stringify({ filename: 'backup-2026.sql' }),
      });
      const args = mockSpawn.mock.calls[0][1] as string[];
      expect(args).toContain('--single-transaction');
      expect(args).toContain('ON_ERROR_STOP=1');
      expect(args.indexOf('DROP SCHEMA public CASCADE; CREATE SCHEMA public;')).toBeLessThan(
        args.indexOf('--file')
      );
    });

    it('turns a .dump file into SQL, restores that and removes it', async () => {
      mockExistsSync.mockReturnValue(true);
      const [convert, restore] = [createMockProcess(), createMockProcess()];
      mockSpawn.mockReturnValueOnce(convert).mockReturnValueOnce(restore);

      const res = await app.request('/db/restore', {
        method: 'POST',
        body: JSON.stringify({ filename: 'backup-2026.dump' }),
      });
      expect(res.status).toBe(202);
      expect(mockSpawn.mock.calls.map(([command]) => command)).toEqual(['pg_restore']);
      convert.emit('close', 0);
      expect(mockSpawn.mock.calls.map(([command]) => command)).toEqual(['pg_restore', 'psql']);
      restore.emit('close', 0);
      expect(mockUnlinkSync).toHaveBeenCalledWith(expect.stringContaining('backup-2026.dump.tmp'));
    });

    it.each(['', 'COPY public.notes (id) FROM stdin;\n1\n'])(
      'refuses a backup that was cut off (%j), which would empty the database',
      async (text) => {
        mockExistsSync.mockReturnValue(true);
        backupText = text;
        const restore = (filename: string) =>
          app.request('/db/restore', { method: 'POST', body: JSON.stringify({ filename }) });

        expect((await restore('backup-2026.sql')).status).toBe(400);
        expect(testOperationStatus.isRunning).toBe(false);
        expect(mockSpawn).not.toHaveBeenCalled();

        const convert = createMockProcess();
        mockSpawn.mockReturnValue(convert);
        await restore('backup-2026.dump');
        convert.emit('close', 0);
        expect(mockSpawn).toHaveBeenCalledTimes(1);
        expect(testOperationStatus.lastResult).toBe('failure');
      }
    );

    it('refuses a JSON export', async () => {
      mockExistsSync.mockReturnValue(true);
      const res = await app.request('/db/restore', {
        method: 'POST',
        body: JSON.stringify({ filename: 'export-2026.json' }),
      });
      expect(res.status).toBe(400);
      expect(testOperationStatus.isRunning).toBe(false);
      expect(mockSpawn).not.toHaveBeenCalled();
    });

    it('handles stdout data from restore process', async () => {
      mockExistsSync.mockReturnValue(true);
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc);
      await app.request('/db/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: 'backup-2026.sql' }),
      });
      proc.stdout.emit('data', Buffer.from('Restoring table messages...'));
      expect(testOperationStatus.output).toContain('Restoring table messages...');
    });

    it('handles stderr data from restore process', async () => {
      mockExistsSync.mockReturnValue(true);
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc);
      await app.request('/db/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: 'backup-2026.sql' }),
      });
      proc.stderr.emit('data', Buffer.from('psql: warning: extra args'));
      expect(testOperationStatus.output).toContain('psql: warning: extra args');
    });

    it('sets lastResult success on close with code 0', async () => {
      mockExistsSync.mockReturnValue(true);
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc);
      await app.request('/db/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: 'backup-2026.sql' }),
      });
      proc.emit('close', 0);
      // The tables of an older backup are brought up to date first.
      expect(testOperationStatus.isRunning).toBe(true);
      await vi.waitFor(() => expect(testOperationStatus.isRunning).toBe(false));
      expect(mockInitializeSchema).toHaveBeenCalled();
      expect(testOperationStatus.lastResult).toBe('success');
    });

    it('sets lastResult failure on close with non-zero code', async () => {
      mockExistsSync.mockReturnValue(true);
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc);
      await app.request('/db/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: 'backup-2026.sql' }),
      });
      proc.emit('close', 1);
      expect(testOperationStatus.isRunning).toBe(false);
      expect(testOperationStatus.lastResult).toBe('failure');
      expect(testOperationStatus.lastError as string).toContain('code 1');
    });

    it('sets lastResult failure on process error event', async () => {
      mockExistsSync.mockReturnValue(true);
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc);
      await app.request('/db/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: 'backup-2026.sql' }),
      });
      proc.emit('error', new Error('ENOENT: psql not found'));
      expect(testOperationStatus.isRunning).toBe(false);
      expect(testOperationStatus.lastResult).toBe('failure');
      expect(testOperationStatus.lastError as string).toContain('psql not found');
    });

    it('sets PGPASSWORD in env for restore process', async () => {
      mockExistsSync.mockReturnValue(true);
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc);
      await app.request('/db/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: 'backup-2026.sql' }),
      });
      const spawnOpts = mockSpawn.mock.calls[0][2] as { env: Record<string, string> };
      expect(spawnOpts.env.PGPASSWORD).toBe('testpass');
    });

    it('calls setOperationStatus with isRunning: true and operation restore at start', async () => {
      mockExistsSync.mockReturnValue(true);
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc);
      await app.request('/db/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: 'backup-2026.sql' }),
      });
      expect(mockSetOperationStatus).toHaveBeenCalledWith(
        expect.objectContaining({ isRunning: true, operation: 'restore' })
      );
    });

    it('ignores empty stdout/stderr lines', async () => {
      mockExistsSync.mockReturnValue(true);
      const proc = createMockProcess();
      mockSpawn.mockReturnValue(proc);
      await app.request('/db/restore', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ filename: 'backup-2026.sql' }),
      });
      proc.stdout.emit('data', Buffer.from('  '));
      proc.stderr.emit('data', Buffer.from('\n'));
      expect(testOperationStatus.output).toHaveLength(0);
    });
  });

  // ---------------------------------------------------------------------------
  // DELETE /db/backup/:filename
  // ---------------------------------------------------------------------------
  describe('DELETE /db/backup/:filename', () => {
    it('returns 404 when backup file does not exist', async () => {
      mockExistsSync.mockReturnValue(false);
      const res = await app.request('/db/backup/missing.sql', { method: 'DELETE' });
      expect(res.status).toBe(404);
      const json = await res.json();
      expect(json.error.code).toBe('BACKUP_NOT_FOUND');
    });

    it('deletes the backup file and returns 200 with success message', async () => {
      mockExistsSync.mockReturnValue(true);
      mockUnlinkSync.mockReturnValue(undefined);
      const res = await app.request('/db/backup/old-backup.sql', { method: 'DELETE' });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.message).toContain('Deleted backup');
      expect(mockUnlinkSync).toHaveBeenCalledOnce();
    });

    it('includes the sanitized filename in the success message', async () => {
      mockExistsSync.mockReturnValue(true);
      mockUnlinkSync.mockReturnValue(undefined);
      const res = await app.request('/db/backup/my-backup-2026.sql', { method: 'DELETE' });
      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.data.message).toContain('my-backup-2026');
    });

    it('returns 500 when unlinkSync throws', async () => {
      mockExistsSync.mockReturnValue(true);
      mockUnlinkSync.mockImplementation(() => {
        throw new Error('Permission denied');
      });
      const res = await app.request('/db/backup/locked.sql', { method: 'DELETE' });
      expect(res.status).toBe(500);
      const json = await res.json();
      expect(json.error.code).toBe('DELETE_FAILED');
      expect(json.error.message).toContain('Permission denied');
    });

    it('uses basename to sanitize the filename path parameter', async () => {
      mockExistsSync.mockReturnValue(true);
      mockUnlinkSync.mockReturnValue(undefined);
      // Even if someone passes a path traversal attempt, basename should strip it
      const res = await app.request('/db/backup/backup.sql', { method: 'DELETE' });
      expect(res.status).toBe(200);
      // unlinkSync should be called with a path inside the backup dir
      // Normalize separators for cross-platform comparison (Windows uses backslashes)
      const calledPath = (mockUnlinkSync.mock.calls[0][0] as string).split(sep).join('/');
      expect(calledPath).toContain('/tmp/backups');
    });
  });
});

describe('the client programs of the Docker image', () => {
  it('are not older than its database, which pg_dump refuses', () => {
    const read = (file: string) =>
      readFileSync(new URL(`../../../../../${file}`, import.meta.url), 'utf8');
    const client = Number(/postgresql(\d+)-client/.exec(read('Dockerfile'))?.[1]);
    const server = Number(/pgvector:pg(\d+)/.exec(read('docker-compose.yml'))?.[1]);
    expect(client).toBeGreaterThanOrEqual(server);
  });
});
