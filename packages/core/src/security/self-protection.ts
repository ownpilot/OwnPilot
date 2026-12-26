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

/** True for the directory itself and what is in it. */
function isInside(target: string, directory: string): boolean {
  return target === directory || target.startsWith(directory + path.sep);
}

/** The workspace of the agents. The gateway sets WORKSPACE_DIR at startup. */
function getWorkspace(): string | null {
  const configured = process.env.WORKSPACE_DIR;
  if (!configured) return null;
  let workspace = path.resolve(configured);
  try {
    workspace = fs.realpathSync.native(workspace); // like the paths it is compared with
  } catch {
    // not created yet
  }
  return foldCase(workspace);
}

/**
 * The gateway installs the extensions it finds in data/skills of the workspace
 * when it starts. An agent that could write there could give itself new code, so
 * neither the folder nor the one it is in may be the target of a file tool.
 */
function isExtensionFolder(target: string, workspace: string): boolean {
  const relative = path.relative(workspace, target).toLowerCase(); // macOS ignores the case too
  const skills = path.join('data', 'skills');
  return relative === 'data' || isInside(relative, skills);
}

/**
 * Check if a path is one of OwnPilot's own files: anything below its root,
 * node_modules and .git included, and the extensions that it loads. Not the
 * workspace: in the Docker image that is /app/data/workspace, below the root.
 */
export function isOwnPilotPath(targetPath: string): boolean {
  const target = foldCase(path.resolve(targetPath));
  const workspace = getWorkspace();
  if (workspace && isExtensionFolder(target, workspace)) return true;

  const ownRoot = getOwnPilotRoot();
  if (!ownRoot) return false;
  const root = foldCase(path.resolve(ownRoot));
  if (!isInside(target, root)) return false;
  const isOpen = workspace && workspace !== root && isInside(workspace, root);
  return !isOpen || !isInside(target, workspace);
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
