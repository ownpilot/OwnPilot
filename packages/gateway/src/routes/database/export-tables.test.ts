/**
 * An export has to say about each table whether it has it. Workflows, expenses, projects and
 * reminders were once missing from it, and nothing told the owner.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { EXPORT_TABLES, getTableScope, NOT_EXPORTED } from './shared.js';

/** The tables of the schema, each with its user_id and the tables that it refers to. */
function schemaTables(): Map<string, { user: boolean; parents: string[] }> {
  const dir = join(import.meta.dirname, '..', '..', 'db', 'schema');
  const sql = readdirSync(dir)
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    .map((file) => readFileSync(join(dir, file), 'utf8').replace(/--.*$/gm, ''))
    .join('\n');
  const tables = new Map<string, { user: boolean; parents: string[] }>();
  for (const [, table, body] of sql.matchAll(
    /CREATE TABLE IF NOT EXISTS (\w+)\s*\(\n([\s\S]*?)\n\s*\)/g
  )) {
    tables.set(table!, {
      user: /^\s*user_id TEXT NOT NULL/m.test(body!),
      parents: [...body!.matchAll(/REFERENCES (\w+)/g)].map((match) => match[1]!),
    });
  }
  return tables;
}

describe('the tables of an export', () => {
  const schema = schemaTables();

  it('name every table of the schema, as exported or as left out', () => {
    expect(schema.size).toBeGreaterThan(80);
    const named = [...EXPORT_TABLES, ...Object.keys(NOT_EXPORTED)];
    expect([...named].sort()).toEqual([...schema.keys()].sort());
  });

  it('come after the ones that they refer to', () => {
    const early = EXPORT_TABLES.flatMap((table, at) =>
      schema
        .get(table)!
        // One that the export leaves out would be missing in the import.
        .parents.filter((parent) => !EXPORT_TABLES.slice(0, at + 1).includes(parent))
        .map((parent) => `${table} before ${parent}`)
    );
    expect(early).toEqual([]);
  });

  it('are limited to their owner where they have one', () => {
    const open = EXPORT_TABLES.filter(
      (table) => schema.get(table)!.user && getTableScope(table) !== 'per-user'
    );
    expect(open).toEqual([]);
  });
});
