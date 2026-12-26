/** The files that the image and audio tools read and write. */

import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, relative } from 'node:path';
import { resolveAllowedPath } from '@ownpilot/core/tools';
import { safeFetch } from '../../utils/safe-fetch.js';

const megabytes = (bytes: number) => `${Math.round(bytes / 1024 / 1024)} MB`;

export interface SourceFile {
  data: Buffer;
  filename: string;
  mimeType?: string;
}

/** `source` is a path in the workspace or a URL. */
export async function readSource(
  source: unknown,
  maxBytes: number,
  { workspaceDir, signal }: { workspaceDir?: string; signal?: AbortSignal }
): Promise<SourceFile> {
  if (typeof source !== 'string' || !source.trim()) throw new Error('source is required');
  if (/^https?:\/\//i.test(source)) return download(source, maxBytes, signal);

  const path = await resolveAllowedPath(source, workspaceDir);
  if (!path) throw new Error(`Access denied to path: ${source}`);
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) throw new Error(`File not found: ${source}`);
  if (info.size > maxBytes) {
    throw new Error(`File too large: ${megabytes(info.size)} (max ${megabytes(maxBytes)})`);
  }
  return { data: await readFile(path), filename: basename(path) };
}

async function download(
  url: string,
  maxBytes: number,
  signal: AbortSignal | undefined
): Promise<SourceFile> {
  const timeout = AbortSignal.timeout(60_000);
  const response = await safeFetch(url, {
    signal: signal ? AbortSignal.any([signal, timeout]) : timeout,
  });
  if (!response.ok) throw new Error(`Download failed: HTTP ${response.status}`);
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of response.body ?? []) {
    size += chunk.length;
    if (size > maxBytes) throw new Error(`File too large (max ${megabytes(maxBytes)})`);
    chunks.push(chunk);
  }
  return {
    data: Buffer.concat(chunks),
    filename: basename(new URL(url).pathname),
    mimeType: response.headers.get('content-type')?.split(';')[0]?.trim().toLowerCase(),
  };
}

/** Before the work is done: it can cost money. */
export async function resolveOutput(
  requested: unknown,
  workspaceDir: string | undefined,
  fallback: string
): Promise<string> {
  const wanted = typeof requested === 'string' && requested.trim() ? requested : fallback;
  const path = await resolveAllowedPath(wanted, workspaceDir);
  if (!path) throw new Error(`Access denied to path: ${wanted}`);
  return path;
}

/** Checks again: the name got an ending since then, and a file with it may be a link. */
export async function save(
  path: string,
  data: Buffer,
  workspaceDir: string | undefined
): Promise<void> {
  if (!(await resolveAllowedPath(path, workspaceDir))) {
    throw new Error(`Access denied to path: ${path}`);
  }
  await mkdir(dirname(path), { recursive: true });
  await writeFile(path, data);
}

/** Relative to the workspace: the other tools and the chat page take it as it is. */
export function displayPath(path: string, workspaceDir: string | undefined): string {
  const inside = relative(workspaceDir ?? '.', path);
  return (inside.startsWith('..') || inside === '' ? path : inside).replace(/\\/g, '/');
}
