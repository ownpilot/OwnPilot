import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { expect, it } from 'vitest';

// Modules read process.env while they load, so a later import of load-env
// leaves settings such as WS_ALLOWED_ORIGINS and TRUSTED_PROXY without effect.
it.each([
  ['gateway/src/boot.ts', './boot/load-env.js'],
  ['cli/src/index.ts', './load-env.js'],
])('%s loads .env before any other module', (file, loadEnv) => {
  const source = readFileSync(join(import.meta.dirname, '../../..', file), 'utf8');
  expect(/^import [^;]*?'([^']+)';/m.exec(source)?.[1]).toBe(loadEnv);
});
