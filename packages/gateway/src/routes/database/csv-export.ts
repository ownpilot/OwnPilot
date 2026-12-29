/**
 * Database CSV Export/Import Routes
 *
 * GET /database/export/csv/:table  - Export single table as CSV
 * GET /database/export/csv       - Export all user-facing tables
 * POST /db/import/csv/:table - Import CSV data
 */

import { randomUUID } from 'node:crypto';
import { Hono } from 'hono';
import { apiResponse, apiError, ERROR_CODES, getErrorMessage } from '../helpers.js';
import { getAdapter, type DatabaseAdapter } from '../../db/adapters/index.js';
import { LOCAL_OWNER_ID } from '../../config/defaults.js';
import {
  quoteIdentifier,
  validateColumnName,
  getUserFilter,
  getTableColumnInfo,
  toJsonParam,
} from './shared.js';

export const csvExportRoutes = new Hono();

// Tables that support CSV export with their column mappings
const CSV_TABLES: Record<string, string[]> = {
  expenses: [
    'id',
    'date',
    'amount',
    'currency',
    'category',
    'description',
    'payment_method',
    'tags',
    'notes',
    'source',
    'created_at',
  ],
  habits: [
    'id',
    'user_id',
    'name',
    'description',
    'frequency',
    'target_days',
    'target_count',
    'category',
    'color',
    'icon',
    'streak_current',
    'streak_longest',
    'total_completions',
    'is_archived',
    'created_at',
  ],
  bookmarks: [
    'id',
    'user_id',
    'url',
    'title',
    'description',
    'favicon',
    'category',
    'tags',
    'is_favorite',
    'visit_count',
    'created_at',
  ],
  notes: [
    'id',
    'user_id',
    'title',
    'content',
    'category',
    'tags',
    'is_pinned',
    'is_archived',
    'color',
    'created_at',
    'updated_at',
  ],
  tasks: [
    'id',
    'user_id',
    'title',
    'description',
    'status',
    'priority',
    'due_date',
    'category',
    'tags',
    'created_at',
    'updated_at',
  ],
  contacts: [
    'id',
    'user_id',
    'name',
    'nickname',
    'email',
    'phone',
    'company',
    'job_title',
    'birthday',
    'address',
    'notes',
    'relationship',
    'tags',
    'is_favorite',
    'created_at',
  ],
  calendar_events: [
    'id',
    'user_id',
    'title',
    'description',
    'location',
    'start_time',
    'end_time',
    'all_day',
    'timezone',
    'recurrence',
    'category',
    'tags',
    'color',
    'created_at',
  ],
  captures: [
    'id',
    'user_id',
    'content',
    'type',
    'tags',
    'source',
    'processed',
    'processed_as_type',
    'created_at',
  ],
};

/** How many refused rows an import explains. */
const MAX_REASONS = 5;

/**
 * Excel, LibreOffice and Sheets run a cell that starts with one of these as a formula
 * (CWE-1236). The export puts an apostrophe before it, as Excel itself does, and the
 * import takes it off again. A cell that has one already gets a second, so that each
 * text comes back as it was.
 */
const FORMULA = /^'*[=+\-@\t\r]/;
const GUARDED_FORMULA = /^'+[=+\-@\t\r]/;
/** A negative number is no formula, and with an apostrophe it is no number. */
const PLAIN_NUMBER = /^-?\d+(\.\d+)?$/;

function toCsvCell(value: unknown): string {
  let text = cellText(value);
  if (FORMULA.test(text) && !PLAIN_NUMBER.test(text)) text = `'${text}`;
  return /[",\r\n]|^\s|\s$/.test(text) ? `"${text.replace(/"/g, '""')}"` : text;
}

function cellText(value: unknown): string {
  if (value === null || value === undefined) return '';
  if (Array.isArray(value)) return isPlainList(value) ? value.join(';') : JSON.stringify(value);
  return typeof value === 'object' ? JSON.stringify(value) : String(value);
}

/** Whether `a;b` is enough to get the same list back, see `decodeJsonCell`. */
function isPlainList(list: unknown[]): boolean {
  return list.every((item) => typeof item === 'string' && /^[^;[{\s'=+\-@][^;]*$/.test(item));
}

/** The header and the rows of the owner, newest first. */
async function readTable(
  adapter: DatabaseAdapter,
  table: string,
  columns: string[]
): Promise<{ columns: string[]; rows: string[] }> {
  // The owner is LOCAL_OWNER_ID (what every writer stores), never the auth principal:
  // with an API key that is "apikey:<prefix>...", which owns no rows.
  const { where, params } = getUserFilter(table, LOCAL_OWNER_ID);
  const rows = await adapter.query<Record<string, unknown>>(
    `SELECT ${columns.map(quoteIdentifier).join(', ')} FROM ${quoteIdentifier(table)}${where} ORDER BY created_at DESC`,
    params
  );
  return {
    columns,
    rows: rows.map((row) => columns.map((column) => toCsvCell(row[column])).join(',')),
  };
}

/**
 * CSV single table export
 */
csvExportRoutes.get('/export/csv/:table', async (c) => {
  const tableName = c.req.param('table');

  if (!CSV_TABLES[tableName]) {
    return apiError(
      c,
      {
        code: ERROR_CODES.INVALID_TABLES,
        message: `Table '${tableName}' does not support CSV export. Available: ${Object.keys(CSV_TABLES).join(', ')}`,
      },
      400
    );
  }

  try {
    const adapter = await getAdapter();
    if (!adapter.isConnected()) {
      throw new Error('Database not connected');
    }

    const { columns, rows } = await readTable(adapter, tableName, CSV_TABLES[tableName]);
    const csvContent = [columns.join(','), ...rows].join('\n');
    const filename = `ownpilot-${tableName}-${new Date().toISOString().split('T')[0]}.csv`;

    c.header('Content-Type', 'text/csv');
    c.header('Content-Disposition', `attachment; filename="${filename}"`);

    return c.body(csvContent);
  } catch (err) {
    return apiError(
      c,
      { code: ERROR_CODES.EXPORT_FAILED, message: getErrorMessage(err, 'CSV export failed') },
      500
    );
  }
});

/**
 * CSV all tables export (returns JSON with all CSV data)
 */
csvExportRoutes.get('/export/csv', async (c) => {
  try {
    const adapter = await getAdapter();
    if (!adapter.isConnected()) {
      throw new Error('Database not connected');
    }

    const allCsvData: Record<string, { columns: string[]; rows: string[] }> = {};
    for (const [tableName, columns] of Object.entries(CSV_TABLES)) {
      try {
        allCsvData[tableName] = await readTable(adapter, tableName, columns);
      } catch {
        // Skip tables that fail
      }
    }

    return apiResponse(c, {
      exportedAt: new Date().toISOString(),
      tables: allCsvData,
      tableCount: Object.keys(allCsvData).length,
    });
  } catch (err) {
    return apiError(
      c,
      { code: ERROR_CODES.EXPORT_FAILED, message: getErrorMessage(err, 'CSV export failed') },
      500
    );
  }
});

/**
 * CSV import for a specific table
 */
csvExportRoutes.post('/import/csv/:table', async (c) => {
  const tableName = c.req.param('table');

  const tableColumns = CSV_TABLES[tableName];
  if (!tableColumns) {
    return apiError(
      c,
      {
        code: ERROR_CODES.INVALID_TABLES,
        message: `Table '${tableName}' does not support CSV import. Available: ${Object.keys(CSV_TABLES).join(', ')}`,
      },
      400
    );
  }

  try {
    const adapter = await getAdapter();
    if (!adapter.isConnected()) {
      throw new Error('Database not connected');
    }

    const csvContent = await c.req.text();
    // Quote-aware parse of the WHOLE content: cells may contain quoted
    // newlines (the exporter wraps any value holding '\n' in quotes), so
    // splitting on '\n' first tears one logical row into several bogus ones
    // and corrupts the data on every export → import round trip (round 57).
    const parsedRows = parseCsvRows(csvContent);

    if (parsedRows.length < 2) {
      return apiError(
        c,
        {
          code: ERROR_CODES.INVALID_IMPORT_DATA,
          message: 'CSV must have header and at least one data row',
        },
        400
      );
    }

    // Parse header
    const rawHeaders = parsedRows[0] ?? [];

    // Plan 11 CSV-001: validate every header against the SQL identifier
    // allowlist (^[a-z_][a-z0-9_]*$). quoteIdentifier below would otherwise
    // turn a malicious header into a quoted string that Postgres treats as
    // a literal column name — the column just doesn't exist and the INSERT
    // fails, but the cost of failing early with a clear 400 is much lower
    // than letting the request reach the database adapter.
    const headers: string[] = [];
    for (const h of rawHeaders) {
      try {
        headers.push(validateColumnName(h.trim()));
      } catch (err) {
        return apiError(
          c,
          {
            code: ERROR_CODES.INVALID_IMPORT_DATA,
            message: `Invalid CSV header: ${getErrorMessage(err, 'malformed')}`,
          },
          400
        );
      }
    }

    // The file's header order is arbitrary (spreadsheet edits reorder
    // columns), so each table column must be mapped to its position in the
    // FILE's header row. Pairing canonical-order columns[j] with file-order
    // values[j] silently assigned values to the wrong columns on every
    // reordered import (round 59).
    const headerIndex = new Map<string, number>();
    headers.forEach((name, index) => headerIndex.set(name, index));
    const columns = tableColumns.filter((col) => headerIndex.has(col));
    // Cells are decoded by the column's SQL type: only json/jsonb columns
    // carry the exporter's array (a;b) / JSON-text encoding. Decoding every
    // column blindly split TEXT like "milk; eggs" into an array (stored as
    // the ARRAY literal {"milk"," eggs"}) and bound tags as an array or bare
    // string, which JSONB rejects — every tagged row failed to import.
    const { jsonColumns } = await getTableColumnInfo(adapter, tableName);

    // Parse rows
    const rows: Record<string, unknown>[] = [];
    for (let i = 1; i < parsedRows.length; i++) {
      const values = parsedRows[i] ?? [];
      const row: Record<string, unknown> = {};
      for (const col of columns) {
        const index = headerIndex.get(col);
        if (index === undefined) continue;
        let val: unknown = values[index];
        if (typeof val === 'string' && GUARDED_FORMULA.test(val)) val = val.slice(1);
        if (typeof val === 'string' && val !== '' && jsonColumns.has(col)) {
          val = toJsonParam(decodeJsonCell(val));
        }
        row[col] = val;
      }
      rows.push(row);
    }

    // Insert rows
    let imported = 0;
    let errors = 0;
    const reasons: string[] = [];

    for (const [index, row] of rows.entries()) {
      try {
        const rawColumns = Object.keys(row).filter(
          (k) => row[k] !== '' && row[k] !== null && row[k] !== undefined
        );
        // A row whose only non-empty column is the upsert key 'id' carries no
        // data: filtering 'id' out of the DO UPDATE SET assignments would emit
        // `ON CONFLICT ("id") DO UPDATE SET ` with a dangling empty SET clause
        // — invalid SQL that the per-row catch silently swallowed as errors++
        // (round 58). Skip it like a fully empty row.
        if (rawColumns.length === 0 || (rawColumns.length === 1 && rawColumns[0] === 'id')) {
          continue;
        }

        // A file from elsewhere has no ids.
        if (!rawColumns.includes('id')) {
          row.id = randomUUID();
          rawColumns.unshift('id');
        }

        const validColumns = rawColumns;
        const validValues = validColumns.map((col) => row[col]);

        const quotedColumns = validColumns.map(quoteIdentifier);
        const placeholders = validColumns.map((_, i) => `$${i + 1}`).join(', ');
        const quotedTable = quoteIdentifier(tableName);

        const sql = `INSERT INTO ${quotedTable} (${quotedColumns.join(', ')}) VALUES (${placeholders}) ON CONFLICT ("id") DO UPDATE SET ${validColumns
          .filter((c) => c !== 'id')
          .map((col) => `${quoteIdentifier(col)} = EXCLUDED.${quoteIdentifier(col)}`)
          .join(', ')}`;

        await adapter.execute(sql, validValues);
        imported++;
      } catch (err) {
        errors++;
        // The header is row 1.
        if (reasons.length < MAX_REASONS) reasons.push(`Row ${index + 2}: ${getErrorMessage(err)}`);
      }
    }

    return apiResponse(c, {
      imported,
      errors,
      reasons,
      message: `Imported ${imported} rows${errors > 0 ? `, ${errors} errors` : ''}`,
    });
  } catch (err) {
    return apiError(
      c,
      { code: ERROR_CODES.IMPORT_FAILED, message: getErrorMessage(err, 'CSV import failed') },
      500
    );
  }
});

/**
 * Decode a CSV cell of a json/jsonb column back to its value, mirroring the
 * exporter: objects/arrays of objects are written as JSON text, plain arrays
 * as a semicolon list ("a;b", a single element as just "a").
 */
function decodeJsonCell(cell: string): unknown {
  if (cell.startsWith('[') || cell.startsWith('{')) {
    try {
      return JSON.parse(cell);
    } catch {
      // Not JSON text — fall through to the list encoding
    }
  }
  return cell.split(';').filter(Boolean);
}

/**
 * Parse CSV content into rows, handling quoted values AND quoted newlines:
 * a cell wrapped in quotes may contain commas and line breaks (the exporter
 * emits exactly that), so row/cell boundaries are only recognized outside
 * quotes. Rows whose cells are all empty are dropped, matching the previous
 * blank-line filtering. CRLF terminators are handled; a CR outside quotes is
 * treated as filler.
 */
function parseCsvRows(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let current = '';
  let inQuotes = false;
  let wasQuoted = false;

  const endCell = () => {
    // Spaces at the ends of a quoted cell belong to its text.
    row.push(wasQuoted ? current : current.trim());
    current = '';
    wasQuoted = false;
  };
  const endRow = () => {
    endCell();
    if (row.some((cell) => cell !== '')) rows.push(row);
    row = [];
  };

  for (let i = 0; i < csv.length; i++) {
    const char = csv[i];
    if (inQuotes) {
      if (char === '"') {
        if (csv[i + 1] === '"') {
          current += '"';
          i++; // Skip next quote
        } else {
          inQuotes = false;
        }
      } else {
        current += char;
      }
    } else if (char === '"') {
      if (current.trim() === '') current = '';
      inQuotes = true;
      wasQuoted = true;
    } else if (char === ',') {
      endCell();
    } else if (char === '\n') {
      endRow();
    } else if (char === '\r') {
      // CRLF: the \n branch ends the row; a lone CR outside quotes is filler
    } else {
      current += char;
    }
  }
  if (current !== '' || row.length > 0) endRow();
  return rows;
}
