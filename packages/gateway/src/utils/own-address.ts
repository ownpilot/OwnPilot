/** Where programs that this gateway starts reach it. `boot.ts` sets HOST and PORT. */
export function ownAddress(): string {
  if (process.env.OWNPILOT_URL) return process.env.OWNPILOT_URL.replace(/\/+$/, '');
  const host = process.env.HOST;
  const name = !host || host === '0.0.0.0' || host === '::' ? '127.0.0.1' : host;
  return `http://${name.includes(':') ? `[${name}]` : name}:${process.env.PORT || '8080'}`;
}
