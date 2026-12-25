/**
 * Loads the .env files. Import this before anything else: other modules read
 * process.env while they load, and imports run before the importer's own code.
 *
 * A variable that is already set stays: the environment wins over the files,
 * and an earlier file over a later one.
 */

import { config } from 'dotenv';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const gatewayRoot = resolve(import.meta.dirname, '../..');

const envPaths = new Set([
  resolve(gatewayRoot, '../../.env'), // monorepo root
  resolve(gatewayRoot, '.env'),
  resolve(process.cwd(), '.env'),
]);

for (const path of envPaths) {
  if (!existsSync(path)) continue;
  config({ path, quiet: true });
  const { getLog } = await import('../services/log.js');
  getLog('Config').info(`Loaded .env from: ${path}`);
}
