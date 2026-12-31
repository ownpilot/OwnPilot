import { spawn } from 'node:child_process';
import { mkdirSync } from 'node:fs';
import { homedir } from 'node:os';
import { join } from 'node:path';
import { findBinary } from '../../utils/find-binary.js';
import { createSanitizedEnv } from '../binary-utils.js';

type Data = Record<string, unknown>;
export function object(value: unknown): Data {
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Data) : {};
}

export function chatGptHome() {
  return join(homedir(), '.ownpilot', 'chatgpt');
}

/** Codex owns OAuth, device authorization and token rotation. Never request raw tokens. */
export function openCodex(notify: (method: string, params: Data) => void, onClose: () => void) {
  const home = chatGptHome();
  const cwd = join(home, 'empty');
  mkdirSync(home, { recursive: true, mode: 0o700 });
  mkdirSync(cwd, { recursive: true, mode: 0o700 });
  const env = createSanitizedEnv('codex');
  delete env.OPENAI_API_KEY;
  delete env.CODEX_API_KEY;
  delete env.OPENAI_BASE_URL;
  // Fixed command only; no model, prompt or user input is ever placed on the command line.
  // Launch the native Windows build directly so close() owns the app-server
  // process. Keep the fixed shell command only for npm's Windows shims.
  const native = process.platform === 'win32' ? findBinary('codex.exe') : null;
  const child = spawn(native ?? 'codex', ['app-server'], {
    cwd,
    env: { ...env, CODEX_HOME: home },
    windowsHide: true,
    shell: process.platform === 'win32' && !native,
    stdio: ['pipe', 'pipe', 'ignore'],
  });
  let closed = false;
  let seq = 0;
  const pending = new Map<
    number,
    { resolve: (value: Data) => void; reject: (reason: Error) => void }
  >();
  function close() {
    if (closed) return;
    closed = true;
    child.stdin.end();
    child.kill();
    for (const entry of pending.values())
      entry.reject(new Error('Codex app-server unavailable or disconnected'));
    pending.clear();
    onClose();
  }
  function send(message: Data) {
    if (!closed) child.stdin.write(JSON.stringify(message) + '\n');
  }
  child.once('error', close);
  child.once('close', close);
  child.stdin.on('error', close);
  child.stdout.on('error', close);
  let buffer = '';
  child.stdout.setEncoding('utf8');
  child.stdout.on('data', (text: string) => {
    buffer += text;
    if (buffer.length > 4_194_304) return close();
    const lines = buffer.split('\n');
    buffer = lines.pop() ?? '';
    for (const line of lines) {
      if (closed || !line.trim()) continue;
      try {
        const msg = object(JSON.parse(line));
        if (typeof msg.method === 'string') {
          if (msg.id != null && msg.method === 'item/tool/call')
            notify(msg.method, object(msg.params));
          else if (msg.id != null)
            send({ id: msg.id, error: { code: -32601, message: 'Unsupported server request' } });
          else notify(msg.method, object(msg.params));
        } else if (typeof msg.id === 'number') {
          const entry = pending.get(msg.id);
          pending.delete(msg.id);
          if (msg.error)
            entry?.reject(
              new Error(
                'Codex rejected the request. Check your login, CLI version and model access.'
              )
            );
          else entry?.resolve(object(msg.result));
        }
      } catch {
        close();
      }
    }
  });
  function request(method: string, params?: Data) {
    return new Promise<Data>((resolve, reject) => {
      if (closed) return reject(new Error('Codex disconnected'));
      const id = ++seq;
      pending.set(id, { resolve, reject });
      send({ id, method, params });
    });
  }
  async function initialize() {
    await request('initialize', {
      clientInfo: { name: 'ownpilot', title: 'OwnPilot', version: '1.0.0' },
      capabilities: { experimentalApi: true },
    });
    send({ method: 'initialized' });
  }
  return { request, initialize, close, cwd };
}
