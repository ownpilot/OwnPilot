/** The files that the image, audio and PDF tools read and write. */

import { mkdir, readFile, stat, writeFile } from 'node:fs/promises';
import { basename, dirname, relative } from 'node:path';
import { resolveAllowedPath } from '@ownpilot/core/tools';
import { download, megabytes } from '../../utils/download.js';

export interface SourceFile {
  data: Buffer;
  filename: string;
  /** Only of a file in the workspace. */
  path?: string;
  mimeType?: string;
}

/** `source` is a path in the workspace or a URL. */
export async function readSource(
  source: unknown,
  maxBytes: number,
  { workspaceDir, signal }: { workspaceDir?: string; signal?: AbortSignal }
): Promise<SourceFile> {
  if (typeof source !== 'string' || !source.trim()) throw new Error('source is required');
  // As readsFromWeb() in core: what counts as a web address there is never a path here.
  if (/^\s*https?:/i.test(source)) {
    const { data, mimeType } = await download(new URL(source).href, maxBytes, { signal });
    return { data, mimeType, filename: basename(new URL(source).pathname) };
  }

  const path = await resolveAllowedPath(source, workspaceDir);
  if (!path) throw new Error(`Access denied to path: ${source}`);
  const info = await stat(path).catch(() => null);
  if (!info?.isFile()) throw new Error(`File not found: ${source}`);
  if (info.size > maxBytes) {
    throw new Error(`File too large: ${megabytes(info.size)} (max ${megabytes(maxBytes)})`);
  }
  return { data: await readFile(path), filename: basename(path), path };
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
