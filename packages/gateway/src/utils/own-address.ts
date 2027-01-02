let listening = 'http://127.0.0.1:8080';

/** Called at startup with what the server listens on. */
export function setOwnAddress(host: string, port: number): void {
  const name = host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  listening = `http://${name.includes(':') ? `[${name}]` : name}:${port}`;
}

/** Where programs that this gateway starts reach it. */
export function ownAddress(): string {
  return process.env.OWNPILOT_URL?.replace(/\/+$/, '') || listening;
}
