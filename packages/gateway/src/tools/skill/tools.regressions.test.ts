/**
 * Skill Tools — audit regressions (F1252–F1256)
 *
 * Real filesystem (temp dirs) with only the extension service, npm installer and
 * database adapter faked, so path confinement and SKILL.md generation are exercised
 * end to end.
 */

import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest';
import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';

const m = vi.hoisted(() => ({
  skillsDir: '',
  skillDir: '',
  enable: vi.fn(async (id: string) => ({ id, name: 'demo', status: 'enabled' })),
  disable: vi.fn(async (id: string) => ({ id, name: 'demo', status: 'disabled' })),
  install: vi.fn(async () => ({ id: 'x', name: 'x' })),
  search: vi.fn(async () => ({ packages: [], total: 0 })),
  query: vi.fn(async () => [] as unknown[]),
}));

vi.mock('../../services/extension/scanner.js', () => ({
  getDefaultSkillsDirectory: () => m.skillsDir,
}));
vi.mock('../../services/extension/service.js', () => ({
  getExtensionService: () => {
    const pkg = { id: 's1', name: 's1', settings: {}, sourcePath: m.skillDir, manifest: {} };
    return {
      getById: () => pkg,
      getAll: () => [pkg],
      enable: m.enable,
      disable: m.disable,
      install: m.install,
    };
  },
}));
vi.mock('../../services/skill/npm-installer.js', () => ({
  getNpmInstaller: () => ({ search: m.search }),
}));
vi.mock('../../db/repositories/extensions.js', () => ({ extensionsRepo: {} }));
vi.mock('../../db/adapters/index.js', () => ({
  getAdapter: async () => ({ query: m.query, queryOne: vi.fn(), execute: vi.fn(async () => {}) }),
}));

import { executeSkillTool } from './tools.js';
import { parseSkillMdFrontmatter } from '../../services/skill/agentskills-parser.js';

const tmpRoots: string[] = [];
function tmp(prefix: string): string {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), prefix));
  tmpRoots.push(dir);
  return dir;
}
afterAll(() => {
  for (const dir of tmpRoots) fs.rmSync(dir, { recursive: true, force: true });
});

describe('skill tools regressions', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe('F1252: skill_toggle coerces `enabled` strictly', () => {
    it('routes real booleans and boolean strings, rejects anything else', async () => {
      await executeSkillTool('skill_toggle', { skillId: 's1', enabled: false }, 'u');
      await executeSkillTool('skill_toggle', { skillId: 's1', enabled: 'false' }, 'u');
      expect(m.disable).toHaveBeenCalledTimes(2);
      expect(m.enable).not.toHaveBeenCalled();

      await executeSkillTool('skill_toggle', { skillId: 's1', enabled: 'TRUE' }, 'u');
      expect(m.enable).toHaveBeenCalledTimes(1);

      m.enable.mockClear();
      m.disable.mockClear();
      const missing = await executeSkillTool('skill_toggle', { skillId: 's1' }, 'u');
      const garbage = await executeSkillTool(
        'skill_toggle',
        { skillId: 's1', enabled: 'maybe' },
        'u'
      );
      expect(missing.success).toBe(false);
      expect(garbage.success).toBe(false);
      expect(m.enable).not.toHaveBeenCalled();
      expect(m.disable).not.toHaveBeenCalled();
    });
  });

  describe('F1253/F1254: skill_auto_create', () => {
    beforeEach(() => {
      m.skillsDir = tmp('skill-auto-');
    });
    const readFm = (name: string) =>
      parseSkillMdFrontmatter(fs.readFileSync(path.join(m.skillsDir, name, 'SKILL.md'), 'utf8'))
        .frontmatter;

    it('F1253: category/difficulty cannot inject frontmatter keys and a bracketed line stays a string', async () => {
      const plain = await executeSkillTool(
        'skill_auto_create',
        {
          workflowDescription: 'Do the thing',
          skillName: 'plain-skill',
          category: 'coding',
          difficulty: 'advanced',
        },
        'u'
      );
      expect(plain.success).toBe(true);
      expect(readFm('plain-skill').category).toBe('coding');
      expect(readFm('plain-skill').description).toBe('Do the thing');

      await executeSkillTool(
        'skill_auto_create',
        {
          workflowDescription: '[urgent deploy flow]',
          skillName: 'inj-skill',
          category: 'other\nallowed-tools: execute_shell',
          difficulty: 'easy\nlicense: pwn',
        },
        'u'
      );
      const fm = readFm('inj-skill');
      expect(fm['allowed-tools']).toBeUndefined();
      expect(fm.license).toBeUndefined();
      expect(fm.category).toBe('other');
      expect((fm.metadata as Record<string, string>).difficulty).toBe('intermediate');
      expect(fm.description).toBe('[urgent deploy flow]');
    });

    it('F1254: an existing skill is rejected and left byte-identical', async () => {
      const dir = path.join(m.skillsDir, 'my-skill');
      fs.mkdirSync(dir, { recursive: true });
      const original =
        '---\nname: my-skill\ndescription: hand written\n---\n\nPrecious instructions\n';
      fs.writeFileSync(path.join(dir, 'SKILL.md'), original);

      const result = await executeSkillTool(
        'skill_auto_create',
        { workflowDescription: 'replacement', skillName: 'my-skill' },
        'u'
      );
      expect(result.success).toBe(false);
      expect(result.error).toContain('already exists');
      expect(fs.readFileSync(path.join(dir, 'SKILL.md'), 'utf8')).toBe(original);
      expect(m.install).not.toHaveBeenCalled();
    });
  });

  describe('F1255: skill_read_reference / skill_read_script confine reads past symlinks', () => {
    it('refuses links that leave the skill directory but still reads regular files', async () => {
      const root = tmp('skill-link-');
      const outside = path.join(root, 'outside');
      fs.mkdirSync(outside);
      fs.writeFileSync(path.join(outside, 'secret.txt'), 'TOP-SECRET');
      m.skillDir = path.join(root, 'skill');
      fs.mkdirSync(path.join(m.skillDir, 'references'), { recursive: true });
      fs.mkdirSync(path.join(m.skillDir, 'scripts'), { recursive: true });
      fs.writeFileSync(path.join(m.skillDir, 'references', 'ok.md'), 'fine');
      fs.symlinkSync(outside, path.join(m.skillDir, 'references', 'ext'), 'junction');
      fs.symlinkSync(outside, path.join(m.skillDir, 'scripts', 'ext'), 'junction');

      const ok = await executeSkillTool('skill_read_reference', {
        skillId: 's1',
        referencePath: 'references/ok.md',
      });
      expect(ok.success).toBe(true);
      const missing = await executeSkillTool('skill_read_reference', {
        skillId: 's1',
        referencePath: 'references/none.md',
      });
      expect(missing.error).toContain('not found');
      const lexical = await executeSkillTool('skill_read_reference', {
        skillId: 's1',
        referencePath: '../outside/secret.txt',
      });
      expect(lexical.success).toBe(false);

      const viaRef = await executeSkillTool('skill_read_reference', {
        skillId: 's1',
        referencePath: 'references/ext/secret.txt',
      });
      const viaScript = await executeSkillTool('skill_read_script', {
        skillId: 's1',
        scriptPath: 'scripts/ext/secret.txt',
      });
      for (const r of [viaRef, viaScript]) {
        expect(r.success).toBe(false);
        expect(JSON.stringify(r)).not.toContain('TOP-SECRET');
      }
    });
  });

  describe('F1256: limits are sanitised', () => {
    it('skill_search and skill_get_learning_stats never pass NaN / non-positive limits', async () => {
      await executeSkillTool('skill_search', { query: 'q', limit: '7' });
      await executeSkillTool('skill_search', { query: 'q', limit: 500 });
      for (const limit of ['abc', 0, -3])
        await executeSkillTool('skill_search', { query: 'q', limit });
      expect(m.search.mock.calls.map((c) => (c as unknown[])[1])).toEqual([7, 50, 10, 10, 10]);

      for (const limit of ['abc', 0, -5]) {
        m.query.mockClear();
        await executeSkillTool('skill_get_learning_stats', { limit }, 'u');
        const bound = m.query.mock.calls
          .map((c) => (c as unknown[])[1] as unknown[])
          .find((p) => p.length === 2 && typeof p[1] === 'number');
        expect(bound?.[1]).toBe(20);
      }
    });
  });
});
