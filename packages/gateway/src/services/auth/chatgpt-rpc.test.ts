import { EventEmitter } from 'node:events';
import { PassThrough } from 'node:stream';
import { expect, it, vi } from 'vitest';
import { openCodex } from './chatgpt-rpc.js';

vi.mock('../../utils/find-binary.js', () => ({ findBinary: () => 'C:/Apps/Codex/codex.exe' }));
const spawn = vi.hoisted(() => vi.fn());
vi.mock('node:child_process', () => ({ spawn }));
vi.mock('node:fs', async (original) => ({ ...(await original<object>()), mkdirSync: vi.fn() }));
vi.mock('../binary-utils.js', () => ({ createSanitizedEnv: () => ({}) }));

it('separates split replies from notifications and rejects pending requests on disconnect', async () => {
  const child = Object.assign(new EventEmitter(), {
    stdin: new PassThrough(),
    stdout: new PassThrough(),
    kill: vi.fn(),
  });
  spawn.mockReturnValue(child);
  const notify = vi.fn();
  const closed = vi.fn();
  const rpc = openCodex(notify, closed);
  expect(spawn).toHaveBeenCalledWith(
    process.platform === 'win32' ? 'C:/Apps/Codex/codex.exe' : 'codex',
    ['app-server'],
    expect.objectContaining({ shell: false, windowsHide: true })
  );
  const init = rpc.initialize();
  const first = JSON.parse(child.stdin.read().toString());
  expect(first.method).toBe('initialize');
  child.stdout.write(`{"id":${first.id},"res`);
  child.stdout.write('ult":{}}\n{"method":"account/login/completed","params":{"success":true}}\n');
  await init;
  expect(notify).toHaveBeenCalledWith('account/login/completed', { success: true });
  expect(JSON.parse(child.stdin.read().toString()).method).toBe('initialized');
  const pending = rpc.request('account/read');
  child.emit('close');
  await expect(pending).rejects.toThrow('disconnected');
  rpc.close();
  expect(closed).toHaveBeenCalledTimes(1);
  expect(child.kill).toHaveBeenCalledTimes(1);
});
