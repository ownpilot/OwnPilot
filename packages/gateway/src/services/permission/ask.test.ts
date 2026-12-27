/** Who decides about a tool call in a chat, with the settings of a new installation. */

import { beforeEach, describe, expect, it, vi } from 'vitest';

vi.mock('@ownpilot/core/services', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hasToolService: () => false,
}));

const { getApprovalManager } = await import('../../autonomy/index.js');
const { decideToolCall, questionFor } = await import('./ask.js');

const ask = vi.fn(async () => true);
const decide = (name: string, args: object = {}, person: typeof ask | undefined = ask) => {
  const inner = { tool_name: `core.${name}`, arguments: args };
  const call = { id: 'c', name: 'use_tool', arguments: JSON.stringify(inner) };
  return decideToolCall('user', call, {}, person);
};

describe('decideToolCall', () => {
  beforeEach(() => {
    ask.mockReset().mockResolvedValue(true);
    getApprovalManager().resetUserConfig('user');
  });

  it.each([
    'config_set_entry',
    'toggle_extension',
    'update_pulse_settings',
    'npm_install',
    'npm_run',
    'gh_pr_create',
    'gh_issue_create',
    'send_email',
    'delete_file',
  ])('asks before %s, and follows the answer', async (tool) => {
    expect(await decide(tool)).toEqual({ approved: true });
    expect(ask).toHaveBeenCalledOnce();
    ask.mockResolvedValue(false);
    expect(await decide(tool)).toMatchObject({ approved: false });
  });

  it.each(['add_task', 'read_file', 'git_commit', 'search_web', 'gh_pr_list', 'npm_outdated'])(
    'does not ask for %s',
    async (tool) => {
      expect((await decide(tool)).approved).toBe(true);
      expect(ask).not.toHaveBeenCalled();
    }
  );

  it('refuses where nobody can be asked, and says where it is possible', async () => {
    const result = await decideToolCall(
      'user',
      { id: 'c', name: 'send_email', arguments: '{}' },
      {}
    );
    expect(result).toMatchObject({ approved: false, reason: expect.stringContaining('Telegram') });
  });

  it('never asks for what the user has blocked, also beside something that needs a yes', async () => {
    getApprovalManager().setUserConfig('user', { blockedTools: ['add_note'] });
    const calls = ['send_email', 'add_note'].map((name) => ({ tool_name: `core.${name}` }));
    const batch = { id: 'c', name: 'batch_use_tool', arguments: JSON.stringify({ calls }) };
    expect((await decideToolCall('user', batch, {}, ask)).approved).toBe(false);
    expect(ask).not.toHaveBeenCalled();
  });

  it('asks once, with all that a yes opens, and without secrets', async () => {
    const calls = [
      { tool_name: 'core.send_email', arguments: { to: 'a@b.c' } },
      { tool_name: 'core.add_task', arguments: { title: 'plain' } },
      { tool_name: 'core.config_set_entry', arguments: { data: { api_key: 'sk-1', base: 'x' } } },
    ];
    const batch = { id: 'c', name: 'batch_use_tool', arguments: JSON.stringify({ calls }) };
    expect((await decideToolCall('user', batch, {}, ask)).approved).toBe(true);
    expect(ask).toHaveBeenCalledOnce();
    const [question] = ask.mock.calls[0] as unknown as [{ tools: string; details: string }];
    expect(question.tools).toBe('core.send_email, core.config_set_entry');
    expect(question.details).toContain('a@b.c');
    expect(question.details).toContain('"base": "x"');
    expect(question.details).toContain('"api_key": "(hidden, 4 characters)"');
    // A yes lets it run as well.
    expect(question.details).toContain('plain');
    expect(question.details).not.toContain('sk-1');
  });

  it('shows the whole call when what needs a yes is inside of it', async () => {
    await decide('create_trigger', {
      name: 'T',
      type: 'schedule',
      cron: '* * * * *',
      action_type: 'tool',
      action_payload: { tool: 'send_email', to: 'a@b.c' },
    });
    const [question] = ask.mock.calls[0] as unknown as [{ tools: string; details: string }];
    expect(question.tools).toBe('send_email');
    expect(question.details).toContain('* * * * *');
    expect(question.details).toContain('This runs, now or later:');
  });

  it('hides secrets of any kind and depth, and nothing that only sounds like one', () => {
    const args = {
      botToken: 'sk-1',
      headers: { 'X-Api-Key': 'sk-2', Authorization: ['Bearer sk-3'], cookie: 'sk-4' },
      credentials: { user: 'sk-5', nested: { pin: 65432 } },
      env: {
        AWS_SECRET_ACCESS_KEY: 'sk-6',
        access_key: 'sk-7',
        TOKEN_2: 'sk-8',
        secret_key: 'sk-9',
      },
      action_payload: JSON.stringify({
        api_key: 'sk-10',
        steps: '[{"tokens":["sk-11"]}]',
        to: 'me',
      }),
      max_tokens: 4096,
      token_url: 'https://a.test',
      keywords: 'seen',
    };
    const { details } = questionFor([{ name: 'x', args }], []);
    expect(details).not.toMatch(/sk-\d|65432/);
    expect(details).toContain('https://a.test');
    expect(details).toContain('seen');
    expect(details).toContain('"to": "me"');
    expect(details).toContain('4096');
  });

  it('keeps a blocked command line tool blocked, whatever its own policy says', async () => {
    getApprovalManager().setUserConfig('user', { blockedTools: ['run_cli_tool'] });
    expect((await decide('run_cli_tool', { name: 'eslint' })).approved).toBe(false);
    expect(ask).not.toHaveBeenCalled();
  });
});
