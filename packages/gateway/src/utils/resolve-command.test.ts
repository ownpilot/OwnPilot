import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, it, expect } from 'vitest';
import { resolveCommand } from './resolve-command.js';

describe('resolveCommand', () => {
  it('passes command/args through unchanged on non-Windows', () => {
    expect(resolveCommand('claude', ['-p', 'fix & calc'], false)).toEqual({
      file: 'claude',
      args: ['-p', 'fix & calc'],
    });
  });

  it('quotes every token on Windows so cmd metacharacters are literal (no injection)', () => {
    const r = resolveCommand('claude', ['-p', 'fix & calc.exe'], true);
    expect(r.file).toBe('cmd.exe');
    // Outer-wrapped + each token quoted → the `&` lives inside quotes and is inert.
    expect(r.args).toEqual(['/c', '""claude" "-p" "fix & calc.exe""']);
  });

  it('keeps a multi-word prompt as a single quoted token on Windows', () => {
    const r = resolveCommand('claude', ['-p', 'fix the bug'], true);
    expect(r.args[1]).toBe('""claude" "-p" "fix the bug""');
  });

  it('escapes embedded double quotes on Windows', () => {
    const r = resolveCommand('app', ['say "hi"'], true);
    expect(r.args[1]).toBe('""app" "say ""hi""""');
  });

  it('neutralizes pipe/redirect/chaining metacharacters on Windows', () => {
    const r = resolveCommand('tool', ['a | b > c & d'], true);
    expect(r.args[1]).toBe('""tool" "a | b > c & d""');
  });

  it('keeps a backslash at the end of a token or before a quote', () => {
    const r = resolveCommand('app', ['C:\\dir\\', 'a\\"b'], true);
    expect(r.args[1]).toBe('""app" "C:\\dir\\\\" "a\\\\""b""');
  });

  describe.runIf(process.platform === 'win32')('on Windows', () => {
    const given = [
      '',
      'a b,c=d',
      'say "hi"',
      '{"X"="Y","Z"="%"}',
      'C:\\dir\\',
      'a\\"b',
      'x & y | z ^ w',
    ];
    const script = 'console.log(JSON.stringify(process.argv.slice(2)))';
    let dir: string;

    beforeAll(() => {
      dir = mkdtempSync(join(tmpdir(), 'resolve command-'));
      writeFileSync(join(dir, 'show.cjs'), script);
      // As npm writes it
      writeFileSync(
        join(dir, 'show.cmd'),
        `@echo off\r\n"${process.execPath}" "%~dp0show.cjs" %*\r\n`
      );
    });
    afterAll(() => rmSync(dir, { recursive: true, force: true }));

    const run = (command: string, args: string[]) => {
      const resolved = resolveCommand(command, args);
      const options = { windowsVerbatimArguments: true, encoding: 'utf8' } as const;
      return JSON.parse(execFileSync(resolved.file, resolved.args, options)) as string[];
    };

    it('a program gets what was given', () => {
      expect(run(process.execPath, [join(dir, 'show.cjs'), ...given])).toEqual(given);
    });

    it('so does one from npm, which is a .cmd file', () => {
      expect(run(join(dir, 'show.cmd'), given)).toEqual(given);
    });
  });
});
