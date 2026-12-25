/**
 * File Workspace Management
 *
 * Manages isolated file system directories for AI-generated code execution.
 * Uses the centralized paths module for consistent data location.
 *
 * Structure (under app data directory):
 * workspace/
 * ├── {session-id}/           # Session-specific workspace
 * │   ├── .meta.json          # Workspace metadata
 * │   ├── scripts/            # Python, JS, shell scripts
 * │   ├── output/             # Output files, results
 * │   ├── temp/               # Temporary files
 * │   └── downloads/          # Downloaded files
 * ├── {session-id-2}/
 * │   └── ...
 * └── _shared/                # Shared files across sessions (legacy)
 */

import {
  existsSync,
  readdirSync,
  statSync,
  lstatSync,
  unlinkSync,
  rmSync,
  mkdirSync,
  writeFileSync,
  readFileSync,
  createWriteStream,
} from 'node:fs';
import { join, resolve, sep, relative, basename } from 'node:path';
import { randomUUID } from 'node:crypto';
import {
  getDataPaths,
  getWorkspacePath,
  initializeDataDirectories,
  type WorkspaceSubdir,
} from '../paths/index.js';
import { MS_PER_DAY, MS_PER_HOUR, MS_PER_MINUTE } from '../config/defaults.js';
import { TTLCache } from '../utils/ttl-cache.js';
import { getLog } from '../services/log.js';

const log = getLog('FileWorkspace');

// Workspace subdirectories
const WORKSPACE_SUBDIRS: WorkspaceSubdir[] = ['scripts', 'output', 'temp', 'downloads'];

interface FileWorkspaceConfig {
  dataDir: string;
  workspaceDir: string;
  scriptsDir: string;
  outputDir: string;
  tempDir: string;
  downloadsDir: string;
}

let fileWorkspaceConfig: FileWorkspaceConfig | null = null;

/**
 * Initialize file workspace directories
 */
export function initializeFileWorkspace(): FileWorkspaceConfig {
  if (fileWorkspaceConfig) {
    return fileWorkspaceConfig;
  }

  // Initialize all data directories (including workspace)
  const paths = initializeDataDirectories();

  fileWorkspaceConfig = {
    dataDir: paths.root,
    workspaceDir: paths.workspace,
    scriptsDir: paths.scripts,
    outputDir: paths.output,
    tempDir: paths.temp,
    downloadsDir: paths.downloads,
  };

  // Set environment variable for code execution tools
  process.env.WORKSPACE_DIR = fileWorkspaceConfig.workspaceDir;

  log.info(`[FileWorkspace] Initialized at: ${fileWorkspaceConfig.workspaceDir}`);

  return fileWorkspaceConfig;
}

/**
 * Get file workspace configuration
 */
export function getFileWorkspaceConfig(): FileWorkspaceConfig {
  if (!fileWorkspaceConfig) {
    return initializeFileWorkspace();
  }
  return fileWorkspaceConfig;
}

/**
 * Get path for a new script file
 */
export function getScriptPath(filename: string): string {
  return join(getWorkspacePath('scripts'), filename);
}

/**
 * Get path for an output file
 */
export function getOutputPath(filename: string): string {
  return join(getWorkspacePath('output'), filename);
}

/**
 * Get path for a temp file
 */
export function getTempPath(filename: string): string {
  return join(getWorkspacePath('temp'), filename);
}

/**
 * Get path for a downloaded file
 */
export function getDownloadPath(filename: string): string {
  return join(getWorkspacePath('downloads'), filename);
}

/**
 * List files in a workspace subdirectory
 */
export function listWorkspaceFiles(subdir: WorkspaceSubdir): {
  name: string;
  path: string;
  size: number;
  modified: Date;
}[] {
  const dir = getWorkspacePath(subdir);

  if (!existsSync(dir)) {
    return [];
  }

  const files = readdirSync(dir);
  return files
    .map((name) => {
      const filePath = join(dir, name);
      const stats = statSync(filePath);
      return {
        name,
        path: filePath,
        size: stats.size,
        modified: stats.mtime,
      };
    })
    .filter((f) => {
      try {
        const stats = statSync(join(dir, f.name));
        return stats.isFile();
      } catch {
        return false;
      }
    });
}

/**
 * Clean old temp files (older than maxAge in hours)
 */
export function cleanTempFiles(maxAgeHours: number = 24): number {
  const tempDir = getWorkspacePath('temp');

  if (!existsSync(tempDir)) {
    return 0;
  }

  const maxAge = maxAgeHours * MS_PER_HOUR;
  const now = Date.now();
  let cleaned = 0;

  const files = readdirSync(tempDir);
  for (const file of files) {
    const filePath = join(tempDir, file);
    try {
      const stats = statSync(filePath);
      if (now - stats.mtime.getTime() > maxAge) {
        if (stats.isDirectory()) {
          rmSync(filePath, { recursive: true });
        } else {
          unlinkSync(filePath);
        }
        cleaned++;
      }
    } catch (err) {
      log.warn('Failed to clean temp file', { file, error: String(err) });
    }
  }

  return cleaned;
}

/**
 * Get workspace statistics
 */
export function getFileWorkspaceStats(): {
  scriptsCount: number;
  outputCount: number;
  tempCount: number;
  downloadsCount: number;
  totalSizeBytes: number;
} {
  let totalSize = 0;
  const counts: Record<string, number> = {};

  for (const subdir of WORKSPACE_SUBDIRS) {
    const dir = getWorkspacePath(subdir);
    if (!existsSync(dir)) {
      counts[subdir] = 0;
      continue;
    }

    const files = readdirSync(dir);
    counts[subdir] = files.length;

    for (const file of files) {
      try {
        const stats = statSync(join(dir, file));
        if (stats.isFile()) {
          totalSize += stats.size;
        }
      } catch {
        // Ignore
      }
    }
  }

  return {
    scriptsCount: counts['scripts'] ?? 0,
    outputCount: counts['output'] ?? 0,
    tempCount: counts['temp'] ?? 0,
    downloadsCount: counts['downloads'] ?? 0,
    totalSizeBytes: totalSize,
  };
}

/**
 * Check if a path is within the workspace
 */
export function isInFileWorkspace(filePath: string): boolean {
  const workspaceDir = getDataPaths().workspace;
  const resolved = resolve(filePath);
  return resolved.startsWith(workspaceDir + sep) || resolved === workspaceDir;
}

/**
 * Validate that a path is safe for writing
 * Only allows writing to workspace directories
 */
export function validateWritePath(filePath: string): {
  valid: boolean;
  error?: string;
  suggestedPath?: string;
} {
  const resolved = resolve(filePath);

  // Check if in workspace
  if (isInFileWorkspace(resolved)) {
    return { valid: true };
  }

  // Suggest a safe path based on file extension
  const filename = filePath.split(/[/\\]/).pop() ?? 'file';
  const ext = filename.split('.').pop()?.toLowerCase() ?? '';

  let suggestedDir: string;
  if (['py', 'js', 'ts', 'sh', 'bash'].includes(ext)) {
    suggestedDir = getWorkspacePath('scripts');
  } else if (['txt', 'json', 'csv', 'xml', 'html', 'md'].includes(ext)) {
    suggestedDir = getWorkspacePath('output');
  } else {
    suggestedDir = getWorkspacePath('temp');
  }

  return {
    valid: false,
    error: `Cannot write to path outside workspace: ${filePath}`,
    suggestedPath: join(suggestedDir, filename),
  };
}

// =============================================================================
// Session-Based Workspace Management
// =============================================================================

/**
 * Session workspace metadata
 */
interface SessionWorkspaceMeta {
  id: string;
  name: string;
  createdAt: string;
  updatedAt: string;
  userId?: string;
  agentId?: string;
  sessionId?: string;
  description?: string;
  tags?: string[];
}

/**
 * Session workspace info with stats
 */
export interface SessionWorkspaceInfo extends SessionWorkspaceMeta {
  path: string;
  size: number;
  fileCount: number;
}

/**
 * File info in workspace
 */
export interface WorkspaceFileInfo {
  name: string;
  path: string;
  relativePath: string;
  size: number;
  isDirectory: boolean;
  modifiedAt: string;
  children?: WorkspaceFileInfo[];
}

// Session workspace subdirectories
const SESSION_SUBDIRS: WorkspaceSubdir[] = ['scripts', 'output', 'temp', 'downloads'];

/**
 * Validate workspace ID to prevent path traversal via the ID parameter itself.
 * IDs should be UUIDs or short alphanumeric strings — never contain path separators or dots.
 */
function validateWorkspaceId(id: string): string {
  // A bare "." joins to the workspace ROOT itself — every session's files
  // plus the global subdirs — so it must be refused like ".." (F340).
  if (!id || id === '.' || /[/\\]|\.\./.test(id)) {
    throw new Error('Invalid workspace ID');
  }
  return id;
}

/**
 * Create a new session workspace
 */
export function createSessionWorkspace(
  options: {
    name?: string;
    userId?: string;
    agentId?: string;
    sessionId?: string;
    description?: string;
    tags?: string[];
  } = {}
): SessionWorkspaceInfo {
  const workspaceRoot = getDataPaths().workspace;
  const id = options.sessionId || randomUUID().slice(0, 8);
  const now = new Date().toISOString();

  const meta: SessionWorkspaceMeta = {
    id,
    name: options.name || `session-${id}`,
    createdAt: now,
    updatedAt: now,
    userId: options.userId,
    agentId: options.agentId,
    sessionId: options.sessionId || id,
    description: options.description,
    tags: options.tags,
  };

  const workspacePath = join(workspaceRoot, id);

  // Create workspace directories
  mkdirSync(workspacePath, { recursive: true });
  for (const subdir of SESSION_SUBDIRS) {
    mkdirSync(join(workspacePath, subdir), { recursive: true });
  }

  // Write metadata
  writeFileSync(join(workspacePath, '.meta.json'), JSON.stringify(meta, null, 2));

  log.info(`[FileWorkspace] Created session workspace: ${id}`);

  return {
    ...meta,
    path: workspacePath,
    size: 0,
    fileCount: 0,
  };
}

/**
 * Get session workspace by ID
 */
export function getSessionWorkspace(id: string): SessionWorkspaceInfo | null {
  validateWorkspaceId(id);
  const workspaceRoot = getDataPaths().workspace;
  const workspacePath = join(workspaceRoot, id);

  if (!existsSync(workspacePath)) {
    return null;
  }

  const stat = statSync(workspacePath);
  if (!stat.isDirectory()) {
    return null;
  }

  const metaPath = join(workspacePath, '.meta.json');
  let meta: SessionWorkspaceMeta;

  if (existsSync(metaPath)) {
    try {
      meta = JSON.parse(readFileSync(metaPath, 'utf-8'));
    } catch {
      // Invalid meta file, create default
      meta = {
        id,
        name: `session-${id}`,
        createdAt: stat.birthtime.toISOString(),
        updatedAt: stat.mtime.toISOString(),
      };
    }
  } else {
    // Legacy workspace without metadata
    meta = {
      id,
      name: `session-${id}`,
      createdAt: stat.birthtime.toISOString(),
      updatedAt: stat.mtime.toISOString(),
    };
  }

  const { size, fileCount } = calculateDirSize(workspacePath);

  return {
    ...meta,
    path: workspacePath,
    size,
    fileCount,
  };
}

/**
 * Get or create session workspace.
 *
 * Returns full workspace info, which includes a recursive directory walk to
 * compute size/fileCount. Use `getOrCreateSessionWorkspacePath` instead on any
 * path that runs per request.
 */
export function getOrCreateSessionWorkspace(
  sessionId: string,
  agentId?: string,
  userId?: string
): SessionWorkspaceInfo {
  const existing = getSessionWorkspace(sessionId);
  if (existing) {
    return existing;
  }
  return createSessionWorkspace({ sessionId, agentId, userId });
}

/**
 * Resolved workspace directories, keyed by session id.
 *
 * A workspace directory never moves once created, so the mapping is stable for
 * the lifetime of the session. The TTL exists only to bound the map.
 */
const sessionWorkspacePathCache = new TTLCache<string, string>({
  defaultTtlMs: 60 * MS_PER_MINUTE,
  maxEntries: 1000,
});

/**
 * Get or create a session workspace, returning only its directory path.
 *
 * This is the variant for hot paths (chat runs it on every message). The full
 * `getOrCreateSessionWorkspace` returns `size`/`fileCount`, which means
 * `calculateDirSize` recursively walks the entire workspace tree with
 * synchronous `readdirSync`/`statSync` — so its cost grows with the number of
 * files the session has accumulated, and it blocks the event loop for all other
 * requests while it runs. Callers that only need the directory (to hand to
 * `setWorkspaceDir` or `getWorkspaceContext`) were paying for a full tree walk
 * per message.
 *
 * After the first call for a session this is a map lookup and no syscall at
 * all. `deleteSessionWorkspace` invalidates the entry.
 */
export function getOrCreateSessionWorkspacePath(
  sessionId: string,
  agentId?: string,
  userId?: string
): string {
  const cached = sessionWorkspacePathCache.get(sessionId);
  if (cached) return cached;

  validateWorkspaceId(sessionId);
  const workspacePath = join(getDataPaths().workspace, sessionId);

  // Cheap existence check — no metadata read, no directory walk.
  if (!existsSync(workspacePath)) {
    const created = createSessionWorkspace({ sessionId, agentId, userId });
    sessionWorkspacePathCache.set(sessionId, created.path);
    return created.path;
  }

  sessionWorkspacePathCache.set(sessionId, workspacePath);
  return workspacePath;
}

/**
 * Drop a cached workspace path. Exported for tests and called on delete.
 */
export function invalidateSessionWorkspacePathCache(sessionId?: string): void {
  if (sessionId === undefined) {
    sessionWorkspacePathCache.clear();
    return;
  }
  sessionWorkspacePathCache.invalidate(sessionId);
}

/**
 * List all session workspaces
 */
export function listSessionWorkspaces(userId?: string): SessionWorkspaceInfo[] {
  const workspaceRoot = getDataPaths().workspace;

  if (!existsSync(workspaceRoot)) {
    return [];
  }

  const entries = readdirSync(workspaceRoot, { withFileTypes: true });
  const workspaces: SessionWorkspaceInfo[] = [];

  for (const entry of entries) {
    // Skip non-directories and special folders
    if (!entry.isDirectory() || entry.name.startsWith('_') || entry.name.endsWith('.zip')) {
      continue;
    }

    const info = getSessionWorkspace(entry.name);
    if (info) {
      // Filter by userId when provided (skip legacy workspaces without userId)
      if (userId && info.userId && info.userId !== userId) {
        continue;
      }
      workspaces.push(info);
    }
  }

  // Sort by updatedAt descending
  workspaces.sort((a, b) => new Date(b.updatedAt).getTime() - new Date(a.updatedAt).getTime());

  return workspaces;
}

/**
 * Get file tree for a session workspace
 */
export function getSessionWorkspaceFiles(id: string, subPath: string = ''): WorkspaceFileInfo[] {
  validateWorkspaceId(id);
  const workspaceRoot = getDataPaths().workspace;
  const workspacePath = resolve(workspaceRoot, id);
  const targetPath = subPath ? resolve(workspacePath, subPath) : workspacePath;

  // Security: ensure subPath doesn't escape workspace
  if (!targetPath.startsWith(workspacePath + sep) && targetPath !== workspacePath) {
    throw new Error('Path traversal attempt detected');
  }

  // Same intermediate-symlink defense as read/write/delete: readdirSync
  // follows a linked directory, so `?path=<link>` would list an arbitrary
  // outside tree (F341).
  rejectSymlinkInPath(workspacePath, targetPath);

  if (!existsSync(targetPath)) {
    return [];
  }

  return buildFileTree(targetPath, workspacePath);
}

const MAX_TREE_DEPTH = 20;

function buildFileTree(dirPath: string, rootPath: string, depth = 0): WorkspaceFileInfo[] {
  if (depth >= MAX_TREE_DEPTH) return [];

  const entries = readdirSync(dirPath, { withFileTypes: true });
  const files: WorkspaceFileInfo[] = [];

  for (const entry of entries) {
    if (entry.name === '.meta.json') continue;

    const fullPath = join(dirPath, entry.name);
    // Never follow a link entry: a dangling one would throw and fail the whole
    // listing, a live one would report the outside target's stats (F341).
    const stat = entry.isSymbolicLink() ? lstatSync(fullPath) : statSync(fullPath);
    const relativePath = relative(rootPath, fullPath);

    const file: WorkspaceFileInfo = {
      name: entry.name,
      path: fullPath,
      relativePath,
      size: stat.size,
      isDirectory: entry.isDirectory(),
      modifiedAt: stat.mtime.toISOString(),
    };

    if (entry.isDirectory()) {
      file.children = buildFileTree(fullPath, rootPath, depth + 1);
      // Calculate directory size from children
      file.size = file.children.reduce((sum, child) => sum + child.size, 0);
    }

    files.push(file);
  }

  // Sort: directories first, then by name
  files.sort((a, b) => {
    if (a.isDirectory && !b.isDirectory) return -1;
    if (!a.isDirectory && b.isDirectory) return 1;
    return a.name.localeCompare(b.name);
  });

  return files;
}

/**
 * Defense-in-depth: refuse to read or write through a symlink in a
 * workspace path. The `fullPath.startsWith(allowedPrefix)` check on its
 * own defends against `..` traversal because `path.join` normalizes the
 * result — but a symlink placed inside the workspace (e.g. by an agent
 * via a spawned `ln -s` or by a process with workspace write access)
 * can satisfy that check while resolving to an arbitrary host file.
 *
 * `lstat` detects the symlink without following it; we refuse outright
 * rather than try to resolve and re-check, because workspace data is
 * expected to be regular files only and a strict policy is easier to
 * reason about than per-call symlink-target validation.
 *
 * Throws on symlink detection; no-ops when the path doesn't exist or
 * when lstat fails (e.g. file removed in a race) — the caller's
 * subsequent fs operation will surface any genuine error.
 */
function rejectSymlinkAt(fullPath: string): void {
  try {
    if (lstatSync(fullPath).isSymbolicLink()) {
      throw new Error('Symlinks are not permitted in workspace paths');
    }
  } catch (err) {
    if (err instanceof Error && err.message.startsWith('Symlinks are not permitted')) throw err;
    // lstat failure (ENOENT race, EACCES) — let the caller's fs op
    // surface the underlying error.
  }
}

/**
 * Reject symlinks in EVERY component of a workspace-relative path, not just
 * the final one. rejectSymlinkAt() lstats only the target — but a symlink
 * planted as an INTERMEDIATE directory (an agent's spawned `ln -s`, or a
 * junction on Windows) passes the lexical `startsWith` prefix check, is
 * followed by every later fs call, and makes lstat of the final component
 * report a regular file — so read/write/delete all resolve OUTSIDE the
 * workspace (runtime-proven, round 70). Missing components no-op, same as
 * rejectSymlinkAt.
 */
function rejectSymlinkInPath(workspacePath: string, fullPath: string): void {
  const rel = relative(workspacePath, fullPath);
  if (!rel) return;
  let current = workspacePath;
  for (const part of rel.split(sep)) {
    if (!part) continue;
    current = join(current, part);
    rejectSymlinkAt(current);
  }
}

/**
 * Read a file from session workspace
 */
export function readSessionWorkspaceFile(id: string, filePath: string): Buffer | null {
  validateWorkspaceId(id);
  const workspaceRoot = getDataPaths().workspace;
  const fullPath = join(workspaceRoot, id, filePath);
  const allowedPrefix = join(workspaceRoot, id) + sep;

  // Security: ensure path is within workspace (trailing sep prevents prefix collision)
  if (!fullPath.startsWith(allowedPrefix)) {
    throw new Error('Path traversal attempt detected');
  }

  if (!existsSync(fullPath)) {
    return null;
  }

  // Defense-in-depth against symlink-based workspace escape — check EVERY
  // path component, not just the final one (an intermediate symlinked
  // directory escapes a final-only check; round 70).
  rejectSymlinkInPath(join(workspaceRoot, id), fullPath);

  return readFileSync(fullPath);
}

/**
 * Write a file to session workspace
 */
export function writeSessionWorkspaceFile(
  id: string,
  filePath: string,
  content: Buffer | string
): void {
  validateWorkspaceId(id);
  const workspaceRoot = getDataPaths().workspace;
  const fullPath = join(workspaceRoot, id, filePath);
  const allowedPrefix = join(workspaceRoot, id) + sep;

  // Path traversal check applies on the unrealized path — the file may
  // not exist yet so we can't call realpath here.
  if (!fullPath.startsWith(allowedPrefix)) {
    throw new Error('Path traversal attempt detected');
  }

  // Defense-in-depth: refuse to traverse a symlink in ANY path component —
  // a symlinked intermediate directory (agent-planted `ln -s`, or a Windows
  // junction) would make both the implicit parent mkdir and the write land
  // outside the workspace. Missing components no-op, so writing to fresh
  // paths still creates parent directories cleanly.
  rejectSymlinkInPath(join(workspaceRoot, id), fullPath);

  // Ensure directory exists. Use existsSync on the parent first; if it
  // already exists we don't mkdir, matching the original behavior and
  // keeping the existsSync call sequence predictable for tests.
  const dir = join(fullPath, '..');
  if (!existsSync(dir)) {
    mkdirSync(dir, { recursive: true });
  }

  writeFileSync(fullPath, content);
  updateSessionWorkspaceMeta(id);
}

/**
 * Delete a file from session workspace
 */
export function deleteSessionWorkspaceFile(id: string, filePath: string): boolean {
  validateWorkspaceId(id);
  const workspaceRoot = getDataPaths().workspace;
  const fullPath = join(workspaceRoot, id, filePath);
  const allowedPrefix = join(workspaceRoot, id) + sep;

  // Security: ensure path is within workspace (trailing sep prevents prefix collision)
  if (!fullPath.startsWith(allowedPrefix)) {
    throw new Error('Path traversal attempt detected');
  }

  // Defense-in-depth: refuse to traverse a symlink in ANY path component —
  // rmSync follows a symlinked intermediate directory and would remove
  // files OUTSIDE the workspace (this op previously had no symlink check at
  // all; round 70).
  rejectSymlinkInPath(join(workspaceRoot, id), fullPath);

  if (!existsSync(fullPath)) {
    return false;
  }

  rmSync(fullPath, { recursive: true, force: true });
  updateSessionWorkspaceMeta(id);
  return true;
}

/**
 * Delete a session workspace
 */
export function deleteSessionWorkspace(id: string): boolean {
  validateWorkspaceId(id);
  const workspaceRoot = getDataPaths().workspace;
  const workspacePath = join(workspaceRoot, id);

  if (!existsSync(workspacePath)) {
    return false;
  }

  rmSync(workspacePath, { recursive: true, force: true });
  // Drop the resolved-path cache entry, or a later chat turn would hand the
  // agent a workspace directory that no longer exists.
  invalidateSessionWorkspacePathCache(id);

  // Also delete zip if exists
  const zipPath = join(workspaceRoot, `${id}.zip`);
  if (existsSync(zipPath)) {
    rmSync(zipPath, { force: true });
  }

  log.info(`[FileWorkspace] Deleted session workspace: ${id}`);
  return true;
}

/**
 * Create a zip archive of session workspace
 * Returns the zip file path
 */
export async function zipSessionWorkspace(id: string): Promise<string> {
  validateWorkspaceId(id);
  const workspaceRoot = getDataPaths().workspace;
  const workspacePath = join(workspaceRoot, id);

  if (!existsSync(workspacePath)) {
    throw new Error(`Workspace ${id} not found`);
  }

  // Dynamic import for archiver (ESM)
  const { ZipArchive } = await import('archiver');

  const zipPath = join(workspaceRoot, `${id}.zip`);

  return new Promise((resolve, reject) => {
    const output = createWriteStream(zipPath);
    const archive = new ZipArchive({ zlib: { level: 9 } });

    const cleanup = (err: Error) => {
      archive.destroy();
      output.destroy();
      reject(err);
    };

    output.on('close', () => {
      log.info(`[FileWorkspace] Created zip: ${zipPath} (${archive.pointer()} bytes)`);
      resolve(zipPath);
    });

    output.on('error', cleanup);
    archive.on('error', cleanup);
    archive.pipe(output);
    archive.directory(workspacePath, basename(workspacePath));
    archive.finalize();
  });
}

/**
 * Clean up old session workspaces
 */
export function cleanupSessionWorkspaces(maxAgeDays: number = 7): {
  deleted: string[];
  kept: string[];
} {
  const workspaces = listSessionWorkspaces();
  const maxAge = maxAgeDays * MS_PER_DAY;
  const now = Date.now();

  const deleted: string[] = [];
  const kept: string[] = [];

  for (const workspace of workspaces) {
    const age = now - new Date(workspace.updatedAt).getTime();

    if (age > maxAge) {
      deleteSessionWorkspace(workspace.id);
      deleted.push(workspace.id);
    } else {
      kept.push(workspace.id);
    }
  }

  if (deleted.length > 0) {
    log.info(`[FileWorkspace] Cleaned up ${deleted.length} old workspaces`);
  }

  return { deleted, kept };
}

/**
 * Smart cleanup of session workspaces
 *
 * Modes:
 * - 'empty': delete workspaces with only .meta.json (fileCount <= 1)
 * - 'old': delete workspaces older than maxAgeDays
 * - 'both': delete workspaces matching either condition
 */
export function smartCleanupSessionWorkspaces(
  mode: 'empty' | 'old' | 'both' = 'both',
  maxAgeDays: number = 30,
  userId?: string
): { deleted: number; kept: number; deletedEmpty: number; deletedOld: number } {
  const workspaces = listSessionWorkspaces(userId);
  const maxAge = maxAgeDays * MS_PER_DAY;
  const now = Date.now();

  let deleted = 0;
  let kept = 0;
  let deletedEmpty = 0;
  let deletedOld = 0;

  for (const workspace of workspaces) {
    const isEmpty = workspace.fileCount <= 1;
    const age = now - new Date(workspace.updatedAt).getTime();
    const isOld = age > maxAge;

    let shouldDelete = false;
    if (mode === 'empty') shouldDelete = isEmpty;
    else if (mode === 'old') shouldDelete = isOld;
    else shouldDelete = isEmpty || isOld;

    if (shouldDelete) {
      deleteSessionWorkspace(workspace.id);
      deleted++;
      if (isEmpty) deletedEmpty++;
      if (isOld) deletedOld++;
    } else {
      kept++;
    }
  }

  if (deleted > 0) {
    log.info(
      `[FileWorkspace] Smart cleanup (${mode}): deleted ${deleted}, kept ${kept} (empty: ${deletedEmpty}, old: ${deletedOld})`
    );
  }

  return { deleted, kept, deletedEmpty, deletedOld };
}

/**
 * Get path for session workspace
 */
export function getSessionWorkspacePath(sessionId: string, subdir?: WorkspaceSubdir): string {
  validateWorkspaceId(sessionId);
  const workspaceRoot = getDataPaths().workspace;
  const basePath = join(workspaceRoot, sessionId);

  if (subdir) {
    return join(basePath, subdir);
  }

  return basePath;
}

/**
 * Calculate directory size and file count
 */
function calculateDirSize(dirPath: string): { size: number; fileCount: number } {
  let size = 0;
  let fileCount = 0;

  const traverse = (path: string, depth = 0) => {
    if (depth >= MAX_TREE_DEPTH) return;
    try {
      const entries = readdirSync(path, { withFileTypes: true });

      for (const entry of entries) {
        const fullPath = join(path, entry.name);

        if (entry.isDirectory()) {
          traverse(fullPath, depth + 1);
        } else {
          try {
            const stat = statSync(fullPath);
            size += stat.size;
            fileCount++;
          } catch {
            // Skip inaccessible files
          }
        }
      }
    } catch {
      // Skip inaccessible directories
    }
  };

  traverse(dirPath);
  return { size, fileCount };
}

/**
 * Update session workspace metadata timestamp
 */
export function updateSessionWorkspaceMeta(
  id: string,
  extra?: Partial<SessionWorkspaceMeta>
): void {
  const workspaceRoot = getDataPaths().workspace;
  const metaPath = join(workspaceRoot, id, '.meta.json');

  if (existsSync(metaPath)) {
    try {
      const meta = JSON.parse(readFileSync(metaPath, 'utf-8')) as SessionWorkspaceMeta;
      meta.updatedAt = new Date().toISOString();
      if (extra) {
        meta.userId ??= extra.userId;
        meta.agentId ??= extra.agentId;
      }
      writeFileSync(metaPath, JSON.stringify(meta, null, 2));
    } catch {
      // Ignore meta update errors
    }
  } else if (extra) {
    // Meta doesn't exist but we have extras — create it
    const now = new Date().toISOString();
    const meta: SessionWorkspaceMeta = {
      id,
      name: `session-${id}`,
      createdAt: now,
      updatedAt: now,
      ...extra,
    };
    try {
      writeFileSync(metaPath, JSON.stringify(meta, null, 2));
    } catch {
      // Ignore write errors
    }
  }
}
