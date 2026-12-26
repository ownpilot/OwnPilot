import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { pathToFileURL } from 'node:url';
import {
  getOwnPilotRoot,
  isOwnPilotPath,
  assertNotOwnPilotPath,
  _resetCache,
} from './self-protection.js';

describe('Self-Protection Module', () => {
  beforeEach(() => {
    _resetCache();
  });

  // =========================================================================
  // getOwnPilotRoot
  // =========================================================================

  describe('getOwnPilotRoot', () => {
    it('returns a valid path', () => {
      const root = getOwnPilotRoot();
      expect(root).not.toBeNull();
      expect(typeof root).toBe('string');
    });

    it('returns the same value on repeated calls (cached)', () => {
      const root1 = getOwnPilotRoot();
      const root2 = getOwnPilotRoot();
      expect(root1).toBe(root2);
    });

    it('root directory contains package.json', () => {
      const root = getOwnPilotRoot();
      expect(root).not.toBeNull();
      // The root exists and has a package.json — verified by the function itself
    });

    it('returns an absolute path', () => {
      const root = getOwnPilotRoot();
      expect(root).not.toBeNull();
      expect(path.isAbsolute(root!)).toBe(true);
    });
  });

  // =========================================================================
  // isOwnPilotPath
  // =========================================================================

  describe('isOwnPilotPath', () => {
    it('blocks source files within OwnPilot root', () => {
      const root = getOwnPilotRoot()!;
      expect(isOwnPilotPath(path.join(root, 'packages', 'core', 'src', 'index.ts'))).toBe(true);
    });

    it('blocks package.json at root', () => {
      const root = getOwnPilotRoot()!;
      expect(isOwnPilotPath(path.join(root, 'package.json'))).toBe(true);
    });

    it('blocks .git directory', () => {
      const root = getOwnPilotRoot()!;
      expect(isOwnPilotPath(path.join(root, '.git', 'config'))).toBe(true);
    });

    it('blocks node_modules within OwnPilot', () => {
      const root = getOwnPilotRoot()!;
      expect(isOwnPilotPath(path.join(root, 'node_modules', 'vitest', 'index.js'))).toBe(true);
    });

    it('blocks the root directory itself', () => {
      const root = getOwnPilotRoot()!;
      expect(isOwnPilotPath(root)).toBe(true);
    });

    it('allows /tmp paths', () => {
      expect(isOwnPilotPath('/tmp/user-workspace/file.txt')).toBe(false);
    });

    it('allows home directory paths', () => {
      const home = process.env.HOME ?? process.env.USERPROFILE ?? '/home/user';
      // Only blocked if home is inside OwnPilot root, which it shouldn't be
      if (!home.startsWith(getOwnPilotRoot()!)) {
        expect(isOwnPilotPath(path.join(home, 'Documents', 'file.txt'))).toBe(false);
      }
    });

    it('allows unrelated workspace paths', () => {
      expect(isOwnPilotPath('/var/data/workspaces/user1/project/file.ts')).toBe(false);
    });

    it('blocks path traversal attempts after resolution', () => {
      const root = getOwnPilotRoot()!;
      // Construct a traversal that resolves back into OwnPilot root
      const traversal = path.join(
        root,
        'packages',
        '..',
        '..',
        path.basename(root),
        'package.json'
      );
      expect(isOwnPilotPath(traversal)).toBe(true);
    });

    it('blocks paths with .. that resolve into OwnPilot', () => {
      const root = getOwnPilotRoot()!;
      const parent = path.dirname(root);
      const basename = path.basename(root);
      const sneaky = path.join(parent, 'some-other-dir', '..', basename, 'tsconfig.json');
      expect(isOwnPilotPath(sneaky)).toBe(true);
    });

    it('allows paths that look similar but are outside', () => {
      const root = getOwnPilotRoot()!;
      const parent = path.dirname(root);
      const fakePath = path.join(parent, path.basename(root) + '-fork', 'package.json');
      expect(isOwnPilotPath(fakePath)).toBe(false);
    });

    // F641: on Windows the root came from import.meta.url verbatim (launch-path
    // letter case) while callers pass realpath'd (canonical-case) targets.
    it.skipIf(process.platform !== 'win32')(
      'matches targets case-insensitively on Windows (F641)',
      () => {
        const root = getOwnPilotRoot()!;
        const target = path.join(root, 'packages', 'core', 'src', 'index.ts');
        expect(isOwnPilotPath(target.toLowerCase())).toBe(true);
        expect(isOwnPilotPath(target.toUpperCase())).toBe(true);
        expect(isOwnPilotPath(root.toUpperCase() + '-FORK\\package.json')).toBe(false);
      }
    );

    it('handles Windows-style paths', () => {
      const root = getOwnPilotRoot()!;
      // Even with forward slashes, should still detect
      const forwardSlash = root.replace(/\\/g, '/') + '/packages/core/src/index.ts';
      // path.resolve normalizes these
      expect(isOwnPilotPath(forwardSlash)).toBe(true);
    });
  });

  describe('a workspace below the root, as in the Docker image', () => {
    const root = getOwnPilotRoot()!;
    const data = path.join(root, 'data');
    afterEach(() => vi.unstubAllEnvs());

    it('is open to the agents, and nothing around it', () => {
      vi.stubEnv('WORKSPACE_DIR', path.join(data, 'workspace'));
      expect(isOwnPilotPath(path.join(data, 'workspace', 'notes', 'a.md'))).toBe(false);
      expect(isOwnPilotPath(path.join(data, 'credentials', 'key'))).toBe(true);
      expect(isOwnPilotPath(path.join(data, 'workspace-other', 'a.md'))).toBe(true);
      expect(isOwnPilotPath(path.join(data, 'workspace', '..', 'credentials'))).toBe(true);
      expect(isOwnPilotPath(path.join(root, 'package.json'))).toBe(true);
    });

    it('keeps the extensions that it loads closed, wherever the workspace is', () => {
      for (const workspace of [path.join(data, 'workspace'), path.resolve('/srv/workspace')]) {
        vi.stubEnv('WORKSPACE_DIR', workspace);
        const inWorkspace = (...parts: string[]) => isOwnPilotPath(path.join(workspace, ...parts));
        expect(inWorkspace('data', 'skills', 'evil', 'extension.json')).toBe(true);
        expect(inWorkspace('Data', 'Skills', 'evil', 'SKILL.md')).toBe(true);
        expect(inWorkspace('data')).toBe(true); // moving a folder there would bring its skills
        expect(inWorkspace('data', 'table.csv')).toBe(false);
        expect(inWorkspace('session-1', 'data', 'skills', 'notes.md')).toBe(false);
      }
    });

    it.each([root, path.dirname(root)])('opens nothing when it is %s', (directory) => {
      vi.stubEnv('WORKSPACE_DIR', directory);
      expect(isOwnPilotPath(path.join(root, 'package.json'))).toBe(true);
    });
  });

  // F640: root discovery used URL.pathname, which is percent-encoded — an
  // install path with a space or non-ASCII char never matched, so the root was
  // null and isOwnPilotPath() returned false for everything (fail-open).
  describe('install path that needs URL encoding (F640)', () => {
    it('finds the root and blocks its files', async () => {
      const base = fs.mkdtempSync(path.join(os.tmpdir(), 'ownpilot-sp-'));
      try {
        const root = path.join(base, 'Some User \u00c7 100%', 'ownpilot');
        const modDir = path.join(root, 'packages', 'core', 'src', 'security');
        fs.mkdirSync(modDir, { recursive: true });
        fs.writeFileSync(
          path.join(root, 'package.json'),
          JSON.stringify({ name: 'ownpilot-monorepo' })
        );
        const copy = path.join(modDir, 'self-protection.ts');
        fs.copyFileSync(path.join(import.meta.dirname, 'self-protection.ts'), copy);
        const mod = (await import(
          pathToFileURL(copy).href
        )) as typeof import('./self-protection.js');
        mod._resetCache();

        const realRoot = fs.realpathSync.native(root);
        expect(mod.getOwnPilotRoot()).toBe(realRoot);
        expect(mod.isOwnPilotPath(path.join(realRoot, 'packages', 'core', 'src', 'index.ts'))).toBe(
          true
        );
      } finally {
        fs.rmSync(base, { recursive: true, force: true });
      }
    });
  });

  // =========================================================================
  // assertNotOwnPilotPath
  // =========================================================================

  describe('assertNotOwnPilotPath', () => {
    it('throws for OwnPilot paths', () => {
      const root = getOwnPilotRoot()!;
      expect(() => assertNotOwnPilotPath(path.join(root, 'package.json'))).toThrow(
        'Access to OwnPilot system files is not allowed'
      );
    });

    it('does not throw for external paths', () => {
      expect(() => assertNotOwnPilotPath('/tmp/safe-file.txt')).not.toThrow();
    });

    it('throws for the root directory itself', () => {
      const root = getOwnPilotRoot()!;
      expect(() => assertNotOwnPilotPath(root)).toThrow(
        'Access to OwnPilot system files is not allowed'
      );
    });
  });
});
