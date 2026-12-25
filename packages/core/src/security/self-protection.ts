/**
 * Self-Protection Module
 *
 * Prevents agent tools from reading, writing, or deleting OwnPilot's own
 * source files. This is a critical security boundary — even fully autonomous
 * agents must NEVER modify the platform that runs them.
 */

import * as path from 'node:path';
import * as fs from 'node:fs';
import { fileURLToPath } from 'node:url';

/** Cached root directory (null = not yet resolved, undefined = not found) */
let cachedRoot: string | undefined | null = null;

/** Windows paths are case-insensitive; compare them case-folded. */
const CASE_INSENSITIVE_FS = process.platform === 'win32';

function foldCase(p: string): string {
  return CASE_INSENSITIVE_FS ? p.toLowerCase() : p;
}

/**
 * Walk up from a starting directory to find the monorepo root.
 * Looks for package.json with name "ownpilot-monorepo".
 */
export function getOwnPilotRoot(): string | null {
  if (cachedRoot !== null) {
    return cachedRoot ?? null;
  }

  // fileURLToPath (not URL.pathname) — pathname stays percent-encoded, so an
  // install path with a space or non-ASCII char never matched any package.json
  // and self-protection silently turned off.
  let dir = path.dirname(fileURLToPath(import.meta.url));

  const root = path.parse(dir).root;

  while (dir !== root) {
    const pkgPath = path.join(dir, 'package.json');
    try {
      const content = fs.readFileSync(pkgPath, 'utf-8');
      const pkg = JSON.parse(content) as { name?: string };
      if (pkg.name === 'ownpilot-monorepo') {
        // Canonicalize: import.meta.url keeps the launch path's letter case
        // (`node d:\proj\...`), while callers compare realpath'd targets.
        let resolved = path.resolve(dir);
        try {
          resolved = fs.realpathSync.native(resolved);
        } catch {
          // keep the resolved path
        }
        cachedRoot = resolved;
        return cachedRoot;
      }
    } catch {
      // package.json doesn't exist or isn't valid JSON — continue
    }
    dir = path.dirname(dir);
  }

  cachedRoot = undefined;
  return null;
}

/**
 * Check if a target path falls within OwnPilot's own directory tree.
 * Resolves the path to absolute before comparison.
 * Also blocks: node_modules and .git within the OwnPilot root.
 */
export function isOwnPilotPath(targetPath: string): boolean {
  const ownRoot = getOwnPilotRoot();
  if (!ownRoot) return false;

  const resolved = foldCase(path.resolve(targetPath));
  const normalizedRoot = foldCase(path.resolve(ownRoot));

  // Exact match or subdirectory
  return resolved === normalizedRoot || resolved.startsWith(normalizedRoot + path.sep);
}

/**
 * Throw if the path is within OwnPilot's directory tree.
 */
export function assertNotOwnPilotPath(targetPath: string): void {
  if (isOwnPilotPath(targetPath)) {
    throw new Error('Access to OwnPilot system files is not allowed');
  }
}

/**
 * Reset the cached root (for testing only).
 */
export function _resetCache(): void {
  cachedRoot = null;
}
