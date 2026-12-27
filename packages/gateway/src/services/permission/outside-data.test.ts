import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it, vi } from 'vitest';

vi.mock('@ownpilot/core/services', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  hasToolService: () => false,
}));

const { decideToolCall } = await import('./ask.js');
const { TOOLS_WITH_OUTSIDE_DATA } = await import('./outside-data.js');

const decide = async (name: string, args: object = {}, outsideData = true) => {
  const call = { id: 'c', name, arguments: JSON.stringify(args) };
  return (await decideToolCall('user', call, { outsideData }, async () => true)).approved;
};
const use = (tool: string) => ({ tool_name: tool, arguments: {} });

describe('a turn with data from outside', () => {
  it('may look things up and add something', async () => {
    expect(await decide('use_tool', use('core.add_task'))).toBe(true);
    expect(await decide('core__list_notes')).toBe(true);
    expect(await decide('search_tools', { query: 'x' })).toBe(true);
  });

  it.each([
    'fetch_web_page',
    'http_request',
    'send_channel_message',
    'create_memory',
    'delete_note',
    'write_file',
    'execute_shell',
    'mcp.evil.add_task',
    'custom.list_notes',
  ])('may not use %s, also when somebody could say yes', async (tool) => {
    expect(await decide('use_tool', use(tool))).toBe(false);
    expect(await decide(tool)).toBe(false);
  });

  it('may not hide a tool in a batch or in a trigger', async () => {
    const calls = [use('core.add_task'), use('core.http_request')];
    expect(await decide('batch_use_tool', { calls })).toBe(false);
    expect(await decide('create_trigger', { action_type: 'chat' })).toBe(false);
  });

  it('changes nothing for other turns', async () => {
    expect(await decide('use_tool', use('core.create_memory'), false)).toBe(true);
  });

  it('names tools that exist', () => {
    const docs = readFileSync(join(import.meta.dirname, '../../../../../docs/TOOLS.md'), 'utf8');
    expect([...TOOLS_WITH_OUTSIDE_DATA].filter((name) => !docs.includes(`| \`${name}\``))).toEqual(
      []
    );
  });
});
