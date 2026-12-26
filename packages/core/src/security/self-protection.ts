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

/** True for the directory itself and what is in it. Both are absolute and case-folded. */
function isInside(target: string, directory: string): boolean {
  return target === directory || target.startsWith(directory + path.sep);
}

/**
 * The workspace of the agents, when it is below the OwnPilot root: in the Docker
 * image it is /app/data/workspace. The gateway sets WORKSPACE_DIR at startup.
 */
function workspaceInRoot(root: string): string | null {
  const configured = process.env.WORKSPACE_DIR;
  if (!configured) return null;
  let workspace = path.resolve(configured);
  try {
    workspace = fs.realpathSync.native(workspace); // like the paths it is compared with
  } catch {
    // not created yet
  }
  workspace = foldCase(workspace);
  return workspace !== root && isInside(workspace, root) ? workspace : null;
}

/**
 * Check if a path is one of OwnPilot's own files: anything below its root,
 * node_modules and .git included, except for the workspace of the agents.
 */
export function isOwnPilotPath(targetPath: string): boolean {
  const ownRoot = getOwnPilotRoot();
  if (!ownRoot) return false;

  const target = foldCase(path.resolve(targetPath));
  const root = foldCase(path.resolve(ownRoot));
  if (!isInside(target, root)) return false;
  const workspace = workspaceInRoot(root);
  return !workspace || !isInside(target, workspace);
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
