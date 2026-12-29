/**
 * DefaultPermissionGate tests — pin the three filters this Phase A
 * implementation absorbs from the old soul-heartbeat onBeforeToolCall
 * callback: skillAccessBlocked, skillAccessAllowed, allowedTools.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { ClawAutonomyPolicy } from '@ownpilot/core/services';

const ext = vi.hoisted(() => ({
  installed: false,
  getToolDefinitions: vi.fn((): unknown[] => []),
}));
// Registered tool names seen by the ToolService (null = service not installed).
const toolSvc = vi.hoisted(() => ({ names: null as string[] | null }));

vi.mock('@ownpilot/core/services', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  hasExtensionService: () => ext.installed,
  getExtensionService: () => ({ getToolDefinitions: ext.getToolDefinitions }),
  hasToolService: () => toolSvc.names !== null,
  getToolService: () => ({ has: (n: string) => toolSvc.names!.includes(n) }),
}));

import { DEFAULT_CLAW_AUTONOMY_POLICY } from '@ownpilot/core/services';
import { ToolRegistry, registerAllTools } from '@ownpilot/core/tools';
import { DefaultPermissionGate, evaluateAutonomyPolicy, FILE_TOOLS } from './gate.js';

beforeEach(() => {
  ext.installed = false;
  ext.getToolDefinitions.mockReset();
  ext.getToolDefinitions.mockReturnValue([]);
  toolSvc.names = null;
});

function policy(overrides: Partial<ClawAutonomyPolicy> = {}): ClawAutonomyPolicy {
  return {
    allowSelfModify: true,
    allowSubclaws: true,
    requireEvidence: false,
    destructiveActionPolicy: 'allow',
    filesystemScopes: [],
    ...overrides,
  };
}

describe('DefaultPermissionGate', () => {
  const gate = new DefaultPermissionGate();

  it('allows when no context is provided', async () => {
    const decision = await gate.check({ actorId: 'a', tool: 'core.foo' });
    expect(decision.type).toBe('allow');
  });

  it('allows when context is empty', async () => {
    const decision = await gate.check({ actorId: 'a', tool: 'core.foo', context: {} });
    expect(decision.type).toBe('allow');
  });

  describe('skillAccessBlocked', () => {
    it('denies a tool from a blocked extension (ext.{id}.*)', async () => {
      const decision = await gate.check({
        actorId: 'a',
        tool: 'ext.untrusted.do_something',
        context: { skillAccessBlocked: ['untrusted'] },
      });
      expect(decision.type).toBe('deny');
      if (decision.type === 'deny') {
        expect(decision.reason).toContain('blocked');
      }
    });

    it('denies a tool from a blocked skill (skill.{id}.*)', async () => {
      const decision = await gate.check({
        actorId: 'a',
        tool: 'skill.malware.exec',
        context: { skillAccessBlocked: ['malware'] },
      });
      expect(decision.type).toBe('deny');
    });

    it('allows a tool not in the block list', async () => {
      const decision = await gate.check({
        actorId: 'a',
        tool: 'ext.trusted.do_something',
        context: { skillAccessBlocked: ['untrusted'] },
      });
      expect(decision.type).toBe('allow');
    });
  });

  describe('skillAccessAllowed', () => {
    it('allows an extension tool from an allowed extension', async () => {
      const decision = await gate.check({
        actorId: 'a',
        tool: 'ext.foo.run',
        context: { skillAccessAllowed: ['foo', 'bar'] },
      });
      expect(decision.type).toBe('allow');
    });

    it('denies an extension tool not from an allowed extension', async () => {
      const decision = await gate.check({
        actorId: 'a',
        tool: 'ext.bad.run',
        context: { skillAccessAllowed: ['foo'] },
      });
      expect(decision.type).toBe('deny');
    });

    it('ignores non-extension tools when skillAccessAllowed is set', async () => {
      const decision = await gate.check({
        actorId: 'a',
        tool: 'core.read_file',
        context: { skillAccessAllowed: ['foo'] },
      });
      expect(decision.type).toBe('allow');
    });
  });

  describe('allowedTools', () => {
    it('allows when the tool matches by exact name', async () => {
      const decision = await gate.check({
        actorId: 'a',
        tool: 'add_task',
        context: { allowedTools: ['add_task', 'list_tasks'] },
      });
      expect(decision.type).toBe('allow');
    });

    it('allows when the tool matches by base name (namespaced)', async () => {
      const decision = await gate.check({
        actorId: 'a',
        tool: 'core.add_task',
        context: { allowedTools: ['add_task'] },
      });
      expect(decision.type).toBe('allow');
    });

    it('denies when the tool is not in allowedTools', async () => {
      const decision = await gate.check({
        actorId: 'a',
        tool: 'core.delete_everything',
        context: { allowedTools: ['add_task'] },
      });
      expect(decision.type).toBe('deny');
      if (decision.type === 'deny') {
        expect(decision.reason).toContain('not in actor');
      }
    });

    // PERM-001: the old `tool.endsWith('.${t}')` check would let
    // `allowedTools: ['delete']` match `db.delete_file` because the suffix
    // `.delete` is contained in `db.delete_file`. Base-name matching
    // requires the entire last segment to match, so this is correctly denied.
    it('denies when only the base-name suffix matches (e.g. delete vs db.delete_file)', async () => {
      const decision = await gate.check({
        actorId: 'a',
        tool: 'db.delete_file',
        context: { allowedTools: ['delete'] },
      });
      expect(decision.type).toBe('deny');
      if (decision.type === 'deny') {
        expect(decision.reason).toContain('not in actor');
      }
    });

    it('allows when the base name matches a namespaced tool', async () => {
      const decision = await gate.check({
        actorId: 'a',
        tool: 'core.delete',
        context: { allowedTools: ['delete'] },
      });
      expect(decision.type).toBe('allow');
    });
  });

  describe('layered policy', () => {
    it('blocked takes precedence over allowed', async () => {
      const decision = await gate.check({
        actorId: 'a',
        tool: 'ext.foo.run',
        context: {
          skillAccessBlocked: ['foo'],
          skillAccessAllowed: ['foo'],
        },
      });
      expect(decision.type).toBe('deny');
    });

    it('passes all three filters when policies are consistent', async () => {
      const decision = await gate.check({
        actorId: 'a',
        tool: 'ext.foo.run',
        context: {
          skillAccessBlocked: ['bar'],
          skillAccessAllowed: ['foo'],
          allowedTools: ['run'],
        },
      });
      expect(decision.type).toBe('allow');
    });
  });

  describe('autonomyPolicy enforcement (via check)', () => {
    it.each(['create_claw', 'delete_claw', 'update_claw', 'apply_claw_fixes'])(
      'does not let a claw have %s run later by a trigger or a workflow',
      async (tool) => {
        for (const [name, args] of [
          ['create_trigger', { action_type: 'tool', action_payload: { tool, claw_id: 'c' } }],
          ['create_workflow', { steps: [{ type: 'tool', tool, arguments: { claw_id: 'c' } }] }],
        ] as const) {
          const decision = await gate.check({
            actorId: 'claw-1',
            tool: name,
            context: { actorType: 'claw', autonomyPolicy: DEFAULT_CLAW_AUTONOMY_POLICY, args },
          });
          expect(decision.type).not.toBe('allow');
        }
      }
    );

    it('denies a destructive tool when destructiveActionPolicy is block', async () => {
      const decision = await gate.check({
        actorId: 'claw-1',
        tool: 'core.delete_file',
        context: {
          actorType: 'claw',
          autonomyPolicy: policy({ destructiveActionPolicy: 'block' }),
          args: { path: '/ws/notes.txt' },
          workspaceDir: '/ws',
        },
      });
      expect(decision.type).toBe('deny');
    });

    it('requires approval for a destructive tool when policy is ask', async () => {
      const decision = await gate.check({
        actorId: 'claw-1',
        tool: 'send_email',
        context: { actorType: 'claw', autonomyPolicy: policy({ destructiveActionPolicy: 'ask' }) },
      });
      expect(decision.type).toBe('require_approval');
    });

    it('allows a destructive tool when policy is allow', async () => {
      const decision = await gate.check({
        actorId: 'claw-1',
        tool: 'send_email',
        context: {
          actorType: 'claw',
          autonomyPolicy: policy({ destructiveActionPolicy: 'allow' }),
        },
      });
      expect(decision.type).toBe('allow');
    });

    it('does nothing when no autonomyPolicy is present (back-compat)', async () => {
      const decision = await gate.check({
        actorId: 'claw-1',
        tool: 'core.delete_file',
        context: { actorType: 'claw', args: { path: '/etc/passwd' } },
      });
      expect(decision.type).toBe('allow');
    });
  });

  // use_tool / batch_use_tool dispatch their target straight to the registry,
  // so the gate must authorize the dispatched tool, not just the meta-tool.
  describe('meta-tool dispatch (use_tool / batch_use_tool)', () => {
    const claw = {
      actorType: 'claw' as const,
      autonomyPolicy: policy({ destructiveActionPolicy: 'block' }),
    };

    it('denies use_tool dispatching a tool the policy blocks', async () => {
      const decision = await gate.check({
        actorId: 'claw-1',
        tool: 'use_tool',
        context: { ...claw, args: { tool_name: 'core.delete_file', arguments: { path: 'a.md' } } },
      });
      expect(decision.type).toBe('deny');
    });

    it('checks the alias spelling the executor rewrites to (send_mail -> send_email)', async () => {
      const decision = await gate.check({
        actorId: 'claw-1',
        tool: 'use_tool',
        context: { ...claw, args: { tool_name: 'send_mail', arguments: {} } },
      });
      expect(decision.type).toBe('deny');
    });

    it('denies a batch when any dispatched call is denied, allows a benign batch', async () => {
      const mixed = await gate.check({
        actorId: 'claw-1',
        tool: 'batch_use_tool',
        context: {
          ...claw,
          args: {
            calls: [
              { tool_name: 'core.list_notes', arguments: {} },
              { tool_name: 'core.send_email', arguments: {} },
            ],
          },
        },
      });
      expect(mixed.type).toBe('deny');
      const benign = await gate.check({
        actorId: 'claw-1',
        tool: 'batch_use_tool',
        context: { ...claw, args: { calls: [{ tool_name: 'core.list_notes', arguments: {} }] } },
      });
      expect(benign.type).toBe('allow');
    });

    it('applies skill blocks and the filesystem scope to the dispatched call', async () => {
      const blocked = await gate.check({
        actorId: 'soul-1',
        tool: 'use_tool',
        context: { skillAccessBlocked: ['foo'], args: { tool_name: 'ext.foo.run' } },
      });
      expect(blocked.type).toBe('deny');
      const outside = await gate.check({
        actorId: 'claw-1',
        tool: 'use_tool',
        context: {
          ...claw,
          workspaceDir: '/ws',
          args: { tool_name: 'core.write_file', arguments: { path: '/etc/passwd' } },
        },
      });
      expect(outside.type).toBe('deny');
      const inside = await gate.check({
        actorId: 'claw-1',
        tool: 'use_tool',
        context: {
          ...claw,
          workspaceDir: '/ws',
          args: { tool_name: 'core.write_file', arguments: { path: 'notes/a.md' } },
        },
      });
      expect(inside.type).toBe('allow');
    });

    it('denies nested meta dispatch and calls with no verifiable target', async () => {
      for (const [tool, args] of [
        ['use_tool', { tool_name: 'use_tool', arguments: { tool_name: 'core.list_notes' } }],
        ['use_tool', { arguments: {} }],
        ['batch_use_tool', { calls: [] }],
        ['batch_use_tool', { calls: [{ tool_name: 'batch_use_tool', arguments: {} }] }],
      ] as const) {
        const decision = await gate.check({ actorId: 'a', tool, context: { args } });
        expect(decision.type).toBe('deny');
      }
    });

    it('judges what a workflow or a trigger would do later', async () => {
      const ask = (tool: string, args: Record<string, unknown>, over = {}) =>
        gate.check({
          actorId: 'claw-1',
          tool,
          context: {
            actorType: 'claw',
            autonomyPolicy: policy({ destructiveActionPolicy: 'block' }),
            args,
            ...over,
          },
        });
      const step = (tool: string, args: object) => ({
        steps: [{ type: 'tool', tool, arguments: args }],
      });
      const mail = { action_type: 'tool', action_payload: { tool: 'core.send_email' } };
      expect((await ask('create_trigger', mail)).type).toBe('deny');
      expect((await ask('create_workflow', step('core.send_email', {}))).type).toBe('deny');
      expect((await ask('create_workflow', step('core.add_task', { t: '{{a}}' }))).type).toBe(
        'allow'
      );
      // The path is not known yet.
      expect((await ask('create_workflow', step('read_file', { path: '{{a}}' }))).type).toBe(
        'require_approval'
      );
      const listed = { allowedTools: ['create_workflow'] };
      expect((await ask('create_workflow', step('add_task', {}), listed)).type).toBe('deny');
    });

    it('admits an allowlisted tool that is also an alias key (write_file -> file_write)', async () => {
      // The executor runs write_file itself (it is registered); file_write is no tool.
      toolSvc.names = ['write_file', 'read_file'];
      const allowed = await gate.check({
        actorId: 'claw-1',
        tool: 'use_tool',
        context: { allowedTools: ['use_tool', 'write_file'], args: { tool_name: 'write_file' } },
      });
      expect(allowed.type).toBe('allow');
      const notListed = await gate.check({
        actorId: 'claw-1',
        tool: 'use_tool',
        context: { allowedTools: ['use_tool', 'read_file'], args: { tool_name: 'write_file' } },
      });
      expect(notListed.type).toBe('deny');
      // Other filters still apply to both spellings.
      toolSvc.names = ['send_email'];
      const blocked = await gate.check({
        actorId: 'claw-1',
        tool: 'use_tool',
        context: {
          ...claw,
          allowedTools: ['use_tool', 'send_email'],
          args: { tool_name: 'send_mail', arguments: {} },
        },
      });
      expect(blocked.type).toBe('deny');
    });

    it('requires the allowlist to name the spelling the executor actually runs', async () => {
      toolSvc.names = ['send_email', 'search', 'search_web'];
      const check = (tool_name: string, allowedTools: string[]) =>
        gate.check({
          actorId: 'claw-1',
          tool: 'use_tool',
          context: { allowedTools: ['use_tool', ...allowedTools], args: { tool_name } },
        });
      // send_mail is no tool, so send_email runs: listing only the alias key is not enough.
      expect((await check('send_mail', ['send_mail'])).type).toBe('deny');
      expect((await check('send_mail', ['send_email'])).type).toBe('allow');
      // `search` is a tool here in its own right: listing only its alias target is not enough,
      // and listing `search` alone is (the executor never rewrites a registered name).
      expect((await check('search', ['search_web'])).type).toBe('deny');
      expect((await check('search', ['search'])).type).toBe('allow');
      // Unknown registry state fails closed: every spelling must be listed.
      toolSvc.names = null;
      expect((await check('search', ['search'])).type).toBe('deny');
      expect((await check('search', ['search', 'search_web'])).type).toBe('allow');
    });
  });

  // The ToolRegistry resolves an un-namespaced base name to its single
  // qualified tool, so `do_x` runs `ext.blocked.do_x` — attribute it.
  describe('un-namespaced tool names and extension scoping', () => {
    beforeEach(() => {
      ext.installed = true;
      ext.getToolDefinitions.mockReturnValue([
        { name: 'do_x', extensionId: 'blocked' },
        { name: 'do_a', extensionId: 'alpha' },
        { name: 'do_b', extensionId: 'beta' },
      ]);
    });

    it('denies the bare name of a blocked extension tool', async () => {
      const decision = await gate.check({
        actorId: 'soul-1',
        tool: 'do_x',
        context: { skillAccessBlocked: ['blocked'] },
      });
      expect(decision.type).toBe('deny');
    });

    it('denies the bare name of a tool outside the allowed extensions', async () => {
      const denied = await gate.check({
        actorId: 'claw-1',
        tool: 'do_b',
        context: { skillAccessAllowed: ['alpha'] },
      });
      expect(denied.type).toBe('deny');
      const allowed = await gate.check({
        actorId: 'claw-1',
        tool: 'do_a',
        context: { skillAccessAllowed: ['alpha'] },
      });
      expect(allowed.type).toBe('allow');
    });

    it('leaves core names and meta-tools alone', async () => {
      for (const tool of ['list_notes', 'search_tools']) {
        const decision = await gate.check({
          actorId: 'claw-1',
          tool,
          context: { skillAccessAllowed: ['alpha'], skillAccessBlocked: ['blocked'] },
        });
        expect(decision.type).toBe('allow');
      }
    });

    it('fails closed for a bare name when the extension lookup throws', async () => {
      ext.getToolDefinitions.mockImplementation(() => {
        throw new Error('down');
      });
      const decision = await gate.check({
        actorId: 'claw-1',
        tool: 'do_b',
        context: { skillAccessAllowed: ['alpha'] },
      });
      expect(decision.type).toBe('deny');
    });
  });
});

describe('evaluateAutonomyPolicy (pure)', () => {
  it('denies claw_update_config when allowSelfModify is false', () => {
    const d = evaluateAutonomyPolicy('claw_update_config', {}, policy({ allowSelfModify: false }));
    expect(d.type).toBe('deny');
  });

  it('allows claw_update_config when allowSelfModify is true', () => {
    const d = evaluateAutonomyPolicy('claw_update_config', {}, policy({ allowSelfModify: true }));
    expect(d.type).toBe('allow');
  });

  // Plan 04 Step 6: pin the default-allow behavior when the boolean
  // field is omitted (undefined). A previous version of this gate used a
  // truthiness check that silently denied tools when the field was
  // absent. The strict `=== false` check is intentional and these tests
  // guard against regressions.
  it('allows claw_update_config when allowSelfModify is undefined (default)', () => {
    const p = policy();
    delete (p as Partial<ClawAutonomyPolicy>).allowSelfModify;
    const d = evaluateAutonomyPolicy('claw_update_config', {}, p);
    expect(d.type).toBe('allow');
  });

  it('denies claw_spawn_subclaw when allowSubclaws is false', () => {
    for (const tool of ['create_claw', 'delete_claw', 'update_claw', 'apply_claw_fixes']) {
      // They would make, or change, a claw without the limits of the caller.
      expect(evaluateAutonomyPolicy(tool, {}, policy({ allowSelfModify: false })).type).toBe(
        'deny'
      );
    }
    const d = evaluateAutonomyPolicy('claw_spawn_subclaw', {}, policy({ allowSubclaws: false }));
    expect(d.type).toBe('deny');
  });

  it('allows claw_spawn_subclaw when allowSubclaws is true', () => {
    const d = evaluateAutonomyPolicy('claw_spawn_subclaw', {}, policy({ allowSubclaws: true }));
    expect(d.type).toBe('allow');
  });

  it('allows claw_spawn_subclaw when allowSubclaws is undefined (default)', () => {
    const p = policy();
    delete (p as Partial<ClawAutonomyPolicy>).allowSubclaws;
    const d = evaluateAutonomyPolicy('claw_spawn_subclaw', {}, p);
    expect(d.type).toBe('allow');
  });

  it('does not treat missing allowSubclaws as a deny (regression for loose !check)', () => {
    // Direct construction with no allowSubclaws at all — this is the
    // shape a fresh claw config produces.
    const loosePolicy: ClawAutonomyPolicy = {
      allowSelfModify: false,
      // allowSubclaws intentionally omitted
      requireEvidence: false,
      destructiveActionPolicy: 'allow',
      filesystemScopes: [],
    };
    const d = evaluateAutonomyPolicy('claw_spawn_subclaw', {}, loosePolicy);
    expect(d.type).toBe('allow');
  });

  it('denies a file path outside the workspace + scopes', () => {
    const d = evaluateAutonomyPolicy(
      'core.write_file',
      { file_path: '/etc/shadow' },
      policy(),
      '/ws'
    );
    expect(d.type).toBe('deny');
    if (d.type === 'deny') expect(d.reason).toContain('filesystem scope');
  });

  it('allows a file path inside the workspace', () => {
    const d = evaluateAutonomyPolicy(
      'core.write_file',
      { file_path: 'sub/out.txt' },
      policy(),
      '/ws'
    );
    expect(d.type).toBe('allow');
  });

  it('allows a file path inside an extra granted scope', () => {
    const d = evaluateAutonomyPolicy(
      'core.write_file',
      { file_path: '/srv/data/x.json' },
      policy({ filesystemScopes: ['/srv/data'] }),
      '/ws'
    );
    expect(d.type).toBe('allow');
  });

  it('blocks a path-traversal escape from the workspace', () => {
    const d = evaluateAutonomyPolicy(
      'core.read_file',
      { path: '../../etc/passwd' },
      policy(),
      '/ws'
    );
    expect(d.type).toBe('deny');
  });

  it.each([
    ['export_expenses', { format: 'csv', outputPath: '../other/a.csv' }],
    ['generate_image', { prompt: 'a cat', outputPath: '/elsewhere/a.png' }],
    ['split_audio', { source: 'a.mp3', outputDir: '/elsewhere' }],
    ['analyze_image', { source: '/elsewhere/photo.png' }],
  ])('keeps %s inside the workspace', (tool, args) => {
    const check = (input: Record<string, unknown>) =>
      evaluateAutonomyPolicy(tool, input, { destructiveActionPolicy: 'allow' } as never, '/ws')
        .type;
    expect(check(args)).toBe('deny');
    expect(check({ source: 'a.png', outputPath: 'out/a.csv' })).toBe('allow');
  });

  it('covers every tool of core that takes a path', () => {
    const registry = new ToolRegistry();
    registerAllTools(registry);
    const missing = registry
      .getDefinitions()
      .filter(({ parameters }) =>
        ['path', 'filePath', 'source', 'outputPath', 'outputDir'].some(
          (name) => name in parameters.properties
        )
      )
      .map(({ name }) => name.replace(/^core\./, ''))
      .filter((name) => !FILE_TOOLS.has(name));
    expect(missing).toEqual(['format_json']); // its path is one in the data
  });

  it('keeps git in the workspace, which it uses without a path', () => {
    const check = (args: Record<string, unknown>) =>
      evaluateAutonomyPolicy('core.git_commit', args, policy(), '/ws').type;
    expect(check({ message: 'x' })).toBe('allow');
    expect(check({ message: 'x', path: 'repo' })).toBe('allow');
    expect(check({ message: 'x', path: '/other/repo' })).toBe('deny');
  });

  it('lets a tool choose the place itself', () => {
    const policy = { destructiveActionPolicy: 'allow' } as never;
    expect(evaluateAutonomyPolicy('generate_image', { prompt: 'x' }, policy, '/ws').type).toBe(
      'allow'
    );
    expect(evaluateAutonomyPolicy('export_expenses', {}, policy, '/ws').type).toBe(
      'require_approval'
    );
  });

  it('fails closed when a file tool under scope exposes no recognizable path arg', () => {
    // Path supplied under an unrecognized key (not in PATH_ARG_KEYS) — the gate
    // cannot verify containment, so it must require approval rather than allow.
    const d = evaluateAutonomyPolicy(
      'core.write_file',
      { unknown_key: '/etc/shadow', content: 'x' },
      policy(),
      '/ws'
    );
    expect(d.type).toBe('require_approval');
  });

  it('still allows recognized path args inside scope (no false positive)', () => {
    const d = evaluateAutonomyPolicy('core.write_file', { path: 'sub/a.txt' }, policy(), '/ws');
    expect(d.type).toBe('allow');
  });

  it('treats a shell script with rm -rf as destructive', () => {
    const d = evaluateAutonomyPolicy(
      'claw_run_script',
      { language: 'shell', script: 'rm -rf /' },
      policy({ destructiveActionPolicy: 'block' })
    );
    expect(d.type).toBe('deny');
  });

  it('treats a benign shell script as non-destructive', () => {
    const d = evaluateAutonomyPolicy(
      'claw_run_script',
      { language: 'shell', script: 'echo hello && ls' },
      policy({ destructiveActionPolicy: 'block' })
    );
    expect(d.type).toBe('allow');
  });

  it('flags git push --force as destructive', () => {
    const d = evaluateAutonomyPolicy(
      'claw_run_script',
      { script: 'git push --force origin main' },
      policy({ destructiveActionPolicy: 'block' })
    );
    expect(d.type).toBe('deny');
  });

  describe('per-category dispositions (categoryPolicies)', () => {
    it('allows a filesystem mutation when filesystem category is allowed, even with a stricter base policy', () => {
      const d = evaluateAutonomyPolicy(
        'core.delete_file',
        { path: '/ws/tmp.txt' },
        policy({
          destructiveActionPolicy: 'block',
          categoryPolicies: { filesystem: 'allow' },
        }),
        '/ws'
      );
      expect(d.type).toBe('allow');
    });

    it('blocks communication when communication category is block, even with a permissive base policy', () => {
      const d = evaluateAutonomyPolicy(
        'send_email',
        {},
        policy({
          destructiveActionPolicy: 'allow',
          categoryPolicies: { communication: 'block' },
        })
      );
      expect(d.type).toBe('deny');
      if (d.type === 'deny') expect(d.reason).toContain('[communication]');
    });

    it('escalates a deploy to approval when deploy category is ask', () => {
      const d = evaluateAutonomyPolicy(
        'deploy',
        {},
        policy({
          destructiveActionPolicy: 'allow',
          categoryPolicies: { deploy: 'ask' },
        })
      );
      expect(d.type).toBe('require_approval');
      if (d.type === 'require_approval') expect(d.reason).toContain('[deploy]');
    });

    it('falls back to destructiveActionPolicy for categories without an override', () => {
      const d = evaluateAutonomyPolicy(
        'git_push',
        {},
        policy({
          destructiveActionPolicy: 'block',
          categoryPolicies: { filesystem: 'allow' }, // vcs not overridden -> falls back to block
        })
      );
      expect(d.type).toBe('deny');
      if (d.type === 'deny') expect(d.reason).toContain('[vcs]');
    });

    it('applies the shell category to destructive shell scripts', () => {
      const d = evaluateAutonomyPolicy(
        'claw_run_script',
        { script: 'rm -rf /tmp/x' },
        policy({
          destructiveActionPolicy: 'allow',
          categoryPolicies: { shell: 'block' },
        })
      );
      expect(d.type).toBe('deny');
      if (d.type === 'deny') expect(d.reason).toContain('[shell]');
    });

    it('is unchanged when categoryPolicies is absent (backward compat)', () => {
      const d = evaluateAutonomyPolicy(
        'send_email',
        {},
        policy({ destructiveActionPolicy: 'ask' })
      );
      expect(d.type).toBe('require_approval');
    });
  });
});
