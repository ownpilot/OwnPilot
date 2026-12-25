/**
 * The UI names the events it waits for as plain text. A name that the gateway
 * never sends fails silently: the page just does not refresh.
 */

import { describe, it, expect } from 'vitest';
import { readdirSync, readFileSync } from 'node:fs';
import { join, relative } from 'node:path';

const PACKAGES = join(import.meta.dirname, '../../..');
const TYPES = join(PACKAGES, 'gateway/src/ws/types.ts');

function sources(dir: string): { file: string; text: string }[] {
  return readdirSync(dir, { recursive: true, encoding: 'utf8' })
    .filter((file) => /\.tsx?$/.test(file) && !/\.test\.tsx?$/.test(file))
    .map((file) => join(dir, file))
    .map((file) => ({ file, text: readFileSync(file, 'utf8') }));
}

function matches(files: { file: string; text: string }[], pattern: RegExp): Map<string, string> {
  const found = new Map<string, string>();
  for (const { file, text } of files) {
    for (const [, name] of text.matchAll(pattern)) found.set(name!, relative(PACKAGES, file));
  }
  return found;
}

const ui = sources(join(PACKAGES, 'ui/src'));
const types = readFileSync(TYPES, 'utf8');

describe('events the UI waits for', () => {
  const gateway = sources(join(PACKAGES, 'gateway/src'))
    .filter(({ file }) => file !== TYPES)
    .map(({ text }) => text)
    .join('\n');
  // subscribe('x', …), also with a type argument of its own
  const waited = matches(ui, /\bsubscribe(?:<[^()]*>)?\(\s*'([^'*]+)'/g);

  it('finds the subscriptions', () => {
    expect(waited.size).toBeGreaterThan(20);
  });

  it.each([...waited])('%s is sent (%s)', (event) => {
    expect(types).toContain(`'${event}':`);
    expect(gateway).toContain(`'${event}'`);
  });
});

describe('data:changed entities the UI looks for', () => {
  const entities = /'data:changed': \{\s*entity:([^;]*);/.exec(types)![1]!;
  const looked = matches(ui, /\b(?:data|p|payload)\.entity === '([^']+)'/g);

  it.each([...looked])('%s exists (%s)', (entity) => {
    expect(entities).toContain(`'${entity}'`);
  });
});
