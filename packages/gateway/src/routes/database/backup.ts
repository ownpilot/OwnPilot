/**
 * Database Backup Routes
 *
 * POST /backup - Create a database backup using pg_dump
 * POST /restore - Restore database from a backup
 * DELETE /backup/:filename - Delete a backup file
 */

import { Hono, type Context } from 'hono';
import { spawn, type ChildProcess } from 'child_process';
import { existsSync, unlinkSync, readdirSync, statSync, openSync, readSync, closeSync } from 'fs';
import { devNull } from 'node:os';
import { createReadStream } from 'node:fs';
import { Readable } from 'node:stream';
import { join, basename } from 'path';
import { z } from 'zod';
import { apiResponse, apiError, ERROR_CODES, sanitizeId, getErrorMessage } from '../helpers.js';
import { getDatabaseConfig } from '../../db/adapters/types.js';
import { getAdapter } from '../../db/adapters/index.js';
import { initializeSchema } from '../../db/schema/index.js';
import { getLog } from '../../services/log.js';
import { operationStatus, setOperationStatus, getBackupDir } from './shared.js';
import { attachmentDisposition } from '../../utils/file-safety.js';
import { validateBody } from '../../middleware/validation.js';
import { createSanitizedEnv } from '../../services/binary-utils.js';
import { findBinary } from '../../utils/find-binary.js';
import { getEventSystem } from '@ownpilot/core/events';
import { getClientIp } from '../../utils/client-ip.js';

const log = getLog('Database');

function toResponseBody(stream: ReturnType<typeof createReadStream>): ReadableStream {
  try {
    return Readable.toWeb(stream);
  } catch {
    return stream as never;
  }
}

// H-S6: cap pg_dump/pg_restore runtime so a hung process doesn't leave
// operationStatus.isRunning = true forever and block all future backups.
const BACKUP_TIMEOUT_MS = parseInt(process.env.DB_BACKUP_TIMEOUT_MS ?? '900000', 10); // 15 min

/**
 * Sanitize a stderr line from pg_dump / pg_restore / psql before pushing it
 * into the operation-status output buffer (which the admin UI reads).
 *
 * Drops lines that contain DB password material, file system paths, or
 * connection-string details that aren't useful diagnostic noise.
 */
function sanitizePgStderr(line: string): string | null {
  const lower = line.toLowerCase();
  if (
    lower.includes('password') ||
    lower.includes('pgpassword') ||
    lower.includes('authentication failed') ||
    lower.includes('pgservicefile') ||
    lower.includes('pgpassfile')
  ) {
    return 'pg_dump: authentication or credential error (see server logs)';
  }
  return line;
}

/**
 * Run pg_dump, pg_restore or psql on the database of the gateway. `done` is called once, with
 * what went wrong, or null.
 */
function runPgTool(command: string, args: string[], done: (error: string | null) => void): void {
  const config = getDatabaseConfig();
  const child: ChildProcess = spawn(command, args, {
    env: {
      ...createSanitizedEnv('postgres'),
      PGHOST: config.postgresHost || 'localhost',
      PGPORT: String(config.postgresPort),
      PGUSER: config.postgresUser || 'ownpilot',
      PGDATABASE: config.postgresDatabase || 'ownpilot',
      PGPASSWORD: config.postgresPassword || '',
      PGOPTIONS: '-c client_min_messages=warning',
    },
  });

  let ended = false;
  const end = (error: string | null) => {
    if (ended) return;
    ended = true;
    clearTimeout(timer);
    if (error) log.error(`[${command}] ${error}`);
    done(error);
  };
  const timer = setTimeout(() => {
    child.kill('SIGKILL');
    end(`${command} timed out after ${BACKUP_TIMEOUT_MS}ms`);
  }, BACKUP_TIMEOUT_MS);
  timer.unref();

  child.stdout?.on('data', (data) => {
    const line = data.toString().trim();
    if (line) operationStatus.output?.push(line);
  });
  child.stderr?.on('data', (data) => {
    const line = data.toString().trim();
    if (!line) return;
    // H-S6: full stderr to server log, sanitized line to operation-status
    log.warn(`${command} stderr: ${line}`);
    const safe = sanitizePgStderr(line);
    if (safe) operationStatus.output?.push(safe);
  });
  child.on('close', (code) => end(code === 0 ? null : `${command} exited with code ${code}`));
  child.on('error', (err) => end(err.message));
}

function finishOperation(error: string | null, message: string): void {
  operationStatus.isRunning = false;
  operationStatus.lastResult = error ? 'failure' : 'success';
  if (error) operationStatus.lastError = error;
  else operationStatus.output?.push(message);
}

/**
 * Whether pg_dump wrote the file to its end. psql takes the end of a file that was cut off for
 * the end of the data, and would leave a database that is empty or half full.
 */
function isCompleteDump(path: string): boolean {
  let file: number | undefined;
  try {
    const { size } = statSync(path);
    const tail = Buffer.alloc(Math.min(size, 1024));
    file = openSync(path, 'r');
    readSync(file, tail, 0, tail.length, size - tail.length);
    return tail.includes('-- PostgreSQL database dump complete');
  } catch (err) {
    log.warn(`Cannot read the backup: ${getErrorMessage(err)}`);
    return false;
  } finally {
    if (file !== undefined) closeSync(file);
  }
}

const INCOMPLETE = 'This backup is not complete, so it cannot be restored.';

function discard(path: string): void {
  try {
    unlinkSync(path);
  } catch {
    // It was never written.
  }
}

/** An answer when a program is missing, before anything starts. */
function missingTool(c: Context, tools: string[]) {
  const missing = tools.find((tool) => !findBinary(tool));
  if (!missing) return null;
  return apiError(
    c,
    {
      code: ERROR_CODES.SERVICE_UNAVAILABLE,
      message: `${missing} is not installed where OwnPilot runs. Install the client tools of PostgreSQL, in the version of your database or a newer one. The JSON export works without them.`,
    },
    503
  );
}

const backupCreateSchema = z.object({
  format: z.enum(['sql', 'custom']).optional(),
});

const backupRestoreSchema = z.object({
  filename: z.string().min(1).max(500),
});

function parseAdminBody<T>(
  raw: unknown,
  schema: z.ZodType<T>
): { ok: true; data: T } | { ok: false; message: string } {
  try {
    return { ok: true, data: validateBody(schema, raw) };
  } catch (e) {
    return { ok: false, message: getErrorMessage(e) };
  }
}

export const backupRoutes = new Hono();

/**
 * GET /backups - List all backup files
 */
backupRoutes.get('/backups', (c) => {
  try {
    const backupDir = getBackupDir();
    const files = readdirSync(backupDir)
      .filter((f) => f.endsWith('.sql') || f.endsWith('.dump') || f.endsWith('.json'))
      .map((filename) => {
        const filepath = join(backupDir, filename);
        const stats = statSync(filepath);
        return {
          filename,
          size: stats.size,
          sizeHuman: formatBytes(stats.size),
          createdAt: stats.birthtime.toISOString(),
          modifiedAt: stats.mtime.toISOString(),
          type: filename.endsWith('.dump') ? 'custom' : filename.endsWith('.json') ? 'json' : 'sql',
        };
      })
      .sort((a, b) => new Date(b.createdAt).getTime() - new Date(a.createdAt).getTime());

    return apiResponse(c, {
      backups: files,
      count: files.length,
      backupDir,
    });
  } catch (err) {
    return apiError(
      c,
      { code: ERROR_CODES.LIST_FAILED, message: getErrorMessage(err, 'Failed to list backups') },
      500
    );
  }
});

/**
 * Format bytes to human readable string
 */
function formatBytes(bytes: number): string {
  if (bytes === 0) return '0 B';
  const k = 1024;
  const sizes = ['B', 'KB', 'MB', 'GB'];
  const i = Math.floor(Math.log(bytes) / Math.log(k));
  return `${parseFloat((bytes / Math.pow(k, i)).toFixed(2))} ${sizes[i]}`;
}

/**
 * Create a database backup using pg_dump
 */
backupRoutes.post('/backup', async (c) => {
  if (operationStatus.isRunning) {
    return apiError(
      c,
      {
        code: ERROR_CODES.OPERATION_IN_PROGRESS,
        message: `A ${operationStatus.operation} operation is already in progress`,
      },
      409
    );
  }

  const missing = missingTool(c, ['pg_dump']);
  if (missing) return missing;

  // Set running flag immediately to prevent TOCTOU race
  setOperationStatus({
    isRunning: true,
    operation: 'backup',
    lastRun: new Date().toISOString(),
    output: [],
  });

  // Audit the backup initiation. Backups expose every credential and
  // setting in the DB once they leave the host, so the operation
  // needs a forensic record.
  getEventSystem().emit('audit.database.backupStarted', 'db-backup', {
    ip: getClientIp(c.req),
  });

  // Check PostgreSQL is connected
  let connected = false;
  try {
    const adapter = await getAdapter();
    connected = adapter.isConnected();
  } catch {
    // Adapter not initialized
  }

  if (!connected) {
    operationStatus.isRunning = false;
    return apiError(
      c,
      { code: ERROR_CODES.POSTGRES_NOT_CONNECTED, message: 'PostgreSQL is not connected.' },
      400
    );
  }

  const rawBackup = await c.req.json().catch(() => ({}));
  const parsedBackup = parseAdminBody(rawBackup, backupCreateSchema);
  if (!parsedBackup.ok) {
    operationStatus.isRunning = false;
    return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: parsedBackup.message }, 400);
  }
  const format = parsedBackup.data.format || 'sql';
  const ext = format === 'custom' ? 'dump' : 'sql';
  const timestamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `backup-${timestamp}.${ext}`;
  const backupPath = join(getBackupDir(), filename);

  // -w: never ask for a password, that would hang.
  const plain = format === 'sql';
  const args = ['-w', '--no-owner', '--no-privileges', plain ? '-Fp' : '-Fc', '-f', backupPath];
  runPgTool('pg_dump', args, (error) => {
    // Half a file would be listed as a backup.
    if (error) discard(backupPath);
    finishOperation(error, `Backup saved to: ${filename}`);
  });

  return apiResponse(
    c,
    {
      message: 'Backup started',
      filename,
      format,
    },
    202
  );
});

/**
 * Restore database from a backup
 */
backupRoutes.post('/restore', async (c) => {
  if (operationStatus.isRunning) {
    return apiError(
      c,
      {
        code: ERROR_CODES.OPERATION_IN_PROGRESS,
        message: `A ${operationStatus.operation} operation is already in progress`,
      },
      409
    );
  }

  const missing = missingTool(c, ['psql', 'pg_restore']);
  if (missing) return missing;

  // Set running flag immediately to prevent TOCTOU race
  setOperationStatus({
    isRunning: true,
    operation: 'restore',
    lastRun: new Date().toISOString(),
    output: [],
  });

  const rawRestore = await c.req.json().catch(() => ({}));
  const parsedRestore = parseAdminBody(rawRestore, backupRestoreSchema);
  if (!parsedRestore.ok) {
    operationStatus.isRunning = false;
    return apiError(c, { code: ERROR_CODES.MISSING_FILENAME, message: parsedRestore.message }, 400);
  }
  const body = parsedRestore.data;

  // Audit the restore initiation. Restoring overwrites the live
  // database — easiest possible privilege escalation (replace the
  // password hash, the JWT secret, the API keys, anything) if the
  // operator's session is hijacked. We log BEFORE doing anything so
  // even a crash mid-restore leaves a trail.
  getEventSystem().emit('audit.database.restoreStarted', 'db-backup', {
    ip: getClientIp(c.req),
    filename: sanitizeId(basename(body.filename)),
  });

  const backupPath = join(getBackupDir(), basename(body.filename)); // Sanitize path

  const isCustomFormat = body.filename.endsWith('.dump');
  if (!isCustomFormat && !body.filename.endsWith('.sql')) {
    operationStatus.isRunning = false;
    return apiError(
      c,
      {
        code: ERROR_CODES.VALIDATION_ERROR,
        message:
          'Only a database backup (.sql or .dump) can be restored. For a JSON export use Import JSON.',
      },
      400
    );
  }

  if (!existsSync(backupPath)) {
    operationStatus.isRunning = false;
    return apiError(
      c,
      {
        code: ERROR_CODES.BACKUP_NOT_FOUND,
        message: `Backup file not found: ${sanitizeId(basename(body.filename))}`,
      },
      404
    );
  }

  if (!isCustomFormat && !isCompleteDump(backupPath)) {
    operationStatus.isRunning = false;
    return apiError(c, { code: ERROR_CODES.VALIDATION_ERROR, message: INCOMPLETE }, 400);
  }

  const restore = (sqlPath: string, done: (error: string | null) => void) =>
    runPgTool(
      'psql',
      [
        '-w',
        '--no-psqlrc',
        '--quiet',
        '--output',
        devNull,
        // All of it or nothing. Without these psql goes on after an error and ends with 0.
        '--single-transaction',
        '--set',
        'ON_ERROR_STOP=1',
        // The file makes each table, which fails where the table is already there.
        '--command',
        'DROP SCHEMA public CASCADE; CREATE SCHEMA public;',
        '--file',
        sqlPath,
      ],
      done
    );
  const finish = (error: string | null) => {
    if (error) {
      operationStatus.output?.push('Nothing was changed.');
      finishOperation(error, '');
      return;
    }
    // The backup can be older than this version of the tables.
    void getAdapter()
      .then((adapter) => initializeSchema((sql) => adapter.exec(sql)))
      .then(
        () =>
          finishOperation(null, 'Restored. Restart OwnPilot now: it still has old data in use.'),
        (err) =>
          finishOperation(
            `The data is restored, but its tables could not be updated: ${getErrorMessage(err)}`,
            ''
          )
      );
  };

  if (isCustomFormat) {
    const sqlPath = `${backupPath}.tmp`;
    const args = ['--no-owner', '--no-privileges', '-f', sqlPath, backupPath];
    runPgTool('pg_restore', args, (error) => {
      const failure = error ?? (isCompleteDump(sqlPath) ? null : INCOMPLETE);
      if (failure) {
        discard(sqlPath);
        return finish(failure);
      }
      restore(sqlPath, (failed) => {
        discard(sqlPath);
        finish(failed);
      });
    });
  } else {
    restore(backupPath, finish);
  }

  return apiResponse(
    c,
    {
      message: 'Restore started',
      filename: body.filename,
    },
    202
  );
});

/**
 * Delete a backup file
 */
backupRoutes.delete('/backup/:filename', (c) => {
  const filename = c.req.param('filename');
  const backupPath = join(getBackupDir(), basename(filename)); // Sanitize path

  if (!existsSync(backupPath)) {
    return apiError(
      c,
      {
        code: ERROR_CODES.BACKUP_NOT_FOUND,
        message: `Backup file not found: ${sanitizeId(basename(filename))}`,
      },
      404
    );
  }

  try {
    unlinkSync(backupPath);
    // Audit backup deletion — destroys a recovery option, must be
    // visible in incident response.
    getEventSystem().emit('audit.database.backupDeleted', 'db-backup', {
      ip: getClientIp(c.req),
      filename: sanitizeId(basename(filename)),
    });
    return apiResponse(c, { message: `Deleted backup: ${sanitizeId(basename(filename))}` });
  } catch (err) {
    return apiError(
      c,
      { code: ERROR_CODES.DELETE_FAILED, message: getErrorMessage(err, 'Failed to delete backup') },
      500
    );
  }
});

/**
 * Download a backup file
 */
backupRoutes.get('/backups/:filename/download', (c) => {
  const filename = c.req.param('filename');
  const backupPath = join(getBackupDir(), basename(filename));

  if (!existsSync(backupPath)) {
    return apiError(
      c,
      {
        code: ERROR_CODES.BACKUP_NOT_FOUND,
        message: `Backup file not found: ${sanitizeId(basename(filename))}`,
      },
      404
    );
  }

  const contentType = filename.endsWith('.json')
    ? 'application/json'
    : filename.endsWith('.dump')
      ? 'application/octet-stream'
      : 'application/sql';

  const stream = createReadStream(backupPath);
  c.header('Content-Type', contentType);
  c.header('Content-Disposition', attachmentDisposition(basename(filename)));

  return new Response(toResponseBody(stream));
});
