/**
 * The tables are made from the SQL in this folder, and not from the migration files. A column that
 * only the code knows makes every write fail, which no test with a mocked database can see.
 */

import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const src = join(import.meta.dirname, '..', '..');
const files = (dir: string): string[] =>
  readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
    .map((file) => join(dir, file));

function schemaColumns(): Map<string, Set<string>> {
  const tables = new Map<string, Set<string>>();
  const add = (table: string, column: string) =>
    tables.set(table, (tables.get(table) ?? new Set()).add(column));
  const sql = files(import.meta.dirname)
    .map((file) => readFileSync(file, 'utf8').replace(/--.*$/gm, ''))
    .join('\n');
  for (const [, table, body] of sql.matchAll(
    /CREATE TABLE IF NOT EXISTS (\w+) \(\n([\s\S]*?)\n\s*\);/g
  )) {
    for (const [, column] of body!.matchAll(/^\s*"?(\w+)"?\s+[A-Za-z]/gm)) add(table!, column!);
  }
  for (const [, table, column] of sql.matchAll(
    /ALTER TABLE (?:IF EXISTS )?(\w+)\s+ADD COLUMN (?:IF NOT EXISTS )?(\w+)/g
  )) {
    add(table!, column!);
  }
  return tables;
}

describe('the columns that the code writes', () => {
  it('are in the schema', () => {
    const tables = schemaColumns();
    expect(tables.size).toBeGreaterThan(80);

    const missing: string[] = [];
    let checked = 0;
    for (const file of files(src).filter((f) => !f.startsWith(import.meta.dirname))) {
      const code = readFileSync(file, 'utf8');
      for (const [, table, list] of code.matchAll(/INSERT INTO (\w+)\s*\(([\w\s,"]+)\)/g)) {
        checked++;
        for (const [column] of list!.matchAll(/\w+/g)) {
          if (!tables.get(table!)?.has(column)) missing.push(`${table}.${column}`);
        }
      }
    }
    expect(checked).toBeGreaterThan(60);
    expect([...new Set(missing)]).toEqual([]);
  });
});
