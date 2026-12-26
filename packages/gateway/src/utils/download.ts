/** Downloads a file into memory, up to a size. */

import { safeFetch } from './safe-fetch.js';

const TIMEOUT_MS = 60_000;

export const megabytes = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

/** `safeFetch` refuses private addresses and keeps `headers` from other hosts. */
export async function download(
  url: string,
  maxBytes: number,
  { signal, headers }: { signal?: AbortSignal; headers?: Record<string, string> } = {}
): Promise<{ data: Buffer; mimeType?: string }> {
  const timeout = AbortSignal.timeout(TIMEOUT_MS);
  const response = await safeFetch(url, {
    headers,
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error(`Download failed: HTTP ${response.status}`);
  }
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > maxBytes) throw new Error(`File too large (max ${megabytes(maxBytes)})`);
    chunks.push(chunk);
  }
  return {
    data: Buffer.concat(chunks),
    mimeType: response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase(),
  };
}
