import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { delimiter, join } from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { findBinary } from './find-binary.js';

const windows = process.platform === 'win32';
const suffix = windows ? '.cmd' : '';

describe('findBinary', () => {
  let dir: string;
  let tool: string;

  beforeEach(() => {
    dir = mkdtempSync(join(tmpdir(), 'find-binary-'));
    tool = join(dir, `my-tool${suffix}`);
    writeFileSync(tool, '');
    chmodSync(tool, 0o755);
    vi.stubEnv('PATHEXT', '.exe;.cmd');
    vi.stubEnv('PATH', [join(dir, 'missing'), dir].join(delimiter));
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    rmSync(dir, { recursive: true, force: true });
  });

  it('finds a command on the PATH', () => {
    expect(findBinary('my-tool')).toBe(tool);
    expect(findBinary(`my-tool${suffix}`)).toBe(tool);
  });

  it('finds an absolute path that is not on the PATH', () => {
    vi.stubEnv('PATH', '');
    expect(findBinary(tool)).toBe(tool);
    expect(findBinary('my-tool')).toBeNull();
  });

  it('takes neither a folder nor a file that cannot be run', () => {
    mkdirSync(join(dir, `folder${suffix}`));
    writeFileSync(join(dir, 'notes.txt'), '', { mode: 0o644 });
    expect(findBinary('folder')).toBeNull();
    expect(findBinary('notes.txt')).toBeNull();
  });

  it('does not search relative to the current directory', () => {
    vi.stubEnv('PATH', '.');
    expect(findBinary('my-tool')).toBeNull();
    expect(findBinary('./my-tool')).toBeNull();
  });

  it('finds the node that runs this test', () => {
    vi.unstubAllEnvs();
    expect(findBinary(process.execPath)).toBe(process.execPath);
  });
});
