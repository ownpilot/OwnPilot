import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { expect, it } from 'vitest';

const PACKAGES = join(import.meta.dirname, '../../..');

// Modules read process.env while they load, so a later import of load-env
// leaves settings such as WS_ALLOWED_ORIGINS and TRUSTED_PROXY without effect.
it.each([
  ['gateway/src/boot.ts', './boot/load-env.js'],
  ['cli/src/index.ts', './load-env.js'],
])('%s loads .env before any other module', (file, loadEnv) => {
  const source = readFileSync(join(PACKAGES, file), 'utf8');
  expect(/^import [^;]*?'([^']+)';/m.exec(source)?.[1]).toBe(loadEnv);
});

it('has loaded every file when the next import runs', () => {
  const root = mkdtempSync(join(tmpdir(), 'ownpilot-env-'));
  try {
    const gateway = join(root, 'packages/gateway');
    mkdirSync(join(gateway, 'src/boot'), { recursive: true });
    const source = readFileSync(join(import.meta.dirname, 'load-env.ts'), 'utf8');
    const stub =
      "import { readFileSync } from 'node:fs';\nconst config = ({ path }) => Object.assign(process.env, Object.fromEntries([readFileSync(path, 'utf8').split('=')]));";
    writeFileSync(
      join(gateway, 'src/boot/load-env.mjs'),
      source.replace("import { config } from 'dotenv';", stub)
    );
    writeFileSync(join(root, '.env'), 'ENV_TEST_A=root');
    writeFileSync(join(gateway, '.env'), 'ENV_TEST_B=gateway');
    writeFileSync(
      join(gateway, 'src/next.mjs'),
      'console.log(process.env.ENV_TEST_A, process.env.ENV_TEST_B, process.env.NoDefaultCurrentDirectoryInExePath);'
    );
    writeFileSync(
      join(gateway, 'src/main.mjs'),
      "import './boot/load-env.mjs';\nimport './next.mjs';"
    );

    const run = spawnSync(process.execPath, [join(gateway, 'src/main.mjs')], {
      cwd: root,
      encoding: 'utf8',
    });
    expect(run.stdout.trim(), run.stderr).toBe('root gateway 1');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});
