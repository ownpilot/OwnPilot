import { describe, expect, it } from 'vitest';
import { soulForbids } from './soul-policy.js';

const OWN = new Set(['claw_plan']);

describe('soulForbids', () => {
  it('blocks a tool by its name, by its group and inside use_tool', async () => {
    expect(await soulForbids({ blockedActions: ['add_task'] }, 'core.add_task', {})).toContain(
      'blockedActions'
    );
    const noCode = { blockedActions: ['execute_code'] };
    for (const tool of [
      'execute_shell',
      'claw_run_script',
      'claw_execute',
      'run_coding_task',
      'run_cli_tool',
    ]) {
      expect(await soulForbids(noCode, tool, {}), tool).toContain('blockedActions');
    }
    expect(
      await soulForbids(noCode, 'use_tool', { tool_name: 'execute_shell', arguments: {} })
    ).toContain('execute_shell');
    expect(await soulForbids(noCode, 'search_web', {})).toBeUndefined();
  });

  it('refuses what could go around its lists, unless it is allowed by name', async () => {
    const soul = { blockedActions: ['delete_file'] };
    for (const tool of [
      'claw_execute',
      'run_coding_task',
      'create_tool',
      'create_claw',
      'message_claw',
      'start_claw',
    ]) {
      expect(await soulForbids(soul, tool, {}), tool).toContain('could do what this soul may not');
      expect(await soulForbids({ ...soul, allowedActions: [tool] }, tool, {})).toBeUndefined();
      expect(await soulForbids({}, tool, {})).toBeUndefined();
    }
  });

  it('lets no prompt run later as the assistant, which has other limits', async () => {
    const soul = { blockedActions: ['delete_file'] };
    const trigger = (action_type?: string) =>
      soulForbids(soul, 'create_trigger', { action_type, action_payload: {} });
    expect(await trigger('chat')).toContain('could do what this soul may not');
    expect(await trigger()).toContain('could do what this soul may not');
    expect(await trigger('notification')).toBeUndefined();
  });

  it('refuses what would need a yes, because nobody is there', async () => {
    expect(
      await soulForbids({ requiresApproval: ['send_message'] }, 'send_channel_message', {})
    ).toContain('requires approval');
  });

  it('takes the allowed actions as a complete list, except for the tools of the runtime', async () => {
    const soul = { allowedActions: ['search_web'] };
    expect(await soulForbids(soul, 'search_web', {}, OWN)).toBeUndefined();
    expect(await soulForbids(soul, 'claw_plan', {}, OWN)).toBeUndefined();
    expect(await soulForbids(soul, 'add_task', {}, OWN)).toContain('allowedActions');
    // Not even these when they are blocked by name.
    expect(await soulForbids({ blockedActions: ['claw_plan'] }, 'claw_plan', {}, OWN)).toContain(
      'blockedActions'
    );
  });

  it('knows an allowed tool also by the name that models give it', async () => {
    const soul = { allowedActions: ['core.create_note'] };
    expect(await soulForbids(soul, 'add_note', {})).toBeUndefined();
    expect(await soulForbids(soul, 'delete_note', {})).toContain('allowedActions');
  });

  it('lets mail go only when it is allowed by name', async () => {
    expect(await soulForbids(undefined, 'send_email', {})).toContain('allowedActions');
    expect(await soulForbids({ allowedActions: ['send_email'] }, 'send_email', {})).toBeUndefined();
  });

  it('refuses a call whose target cannot be known', async () => {
    expect(await soulForbids({}, 'use_tool', {})).toContain('no verifiable target');
  });
});
