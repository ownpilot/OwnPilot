/**
 * Loads the .env files. Import this before anything else: other modules read
 * process.env while they load, and imports run before the importer's own code.
 * There must be no `await` here, or the other imports go on meanwhile.
 *
 * A variable that is already set stays: the environment wins over the files,
 * and an earlier file over a later one.
 */

import { config } from 'dotenv';
import { existsSync } from 'node:fs';
import { resolve } from 'node:path';

const gatewayRoot = resolve(import.meta.dirname, '../..');

const candidates = new Set([
  resolve(gatewayRoot, '../../.env'), // monorepo root
  resolve(gatewayRoot, '.env'),
  resolve(process.cwd(), '.env'),
]);

export const loadedEnvFiles = [...candidates].filter(existsSync);

for (const path of loadedEnvFiles) config({ path, quiet: true });
