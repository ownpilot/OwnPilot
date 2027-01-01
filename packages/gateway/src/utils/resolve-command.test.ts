import { execFileSync } from 'node:child_process';
import { describe, it, expect } from 'vitest';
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

  it.runIf(process.platform === 'win32')('a program gets what was given', async () => {
    const given = ['', 'a b,c=d', 'say "hi"', '{"X"="Y","Z"="%"}', 'C:\\dir\\', 'a & b | c ^ d'];
    const script = 'console.log(JSON.stringify(process.argv.slice(1)))';
    const { file, args } = resolveCommand(process.execPath, ['-e', script, '--', ...given]);
    const out = execFileSync(file, args, { windowsVerbatimArguments: true, encoding: 'utf8' });
    expect(JSON.parse(out)).toEqual(given);
  });
});
