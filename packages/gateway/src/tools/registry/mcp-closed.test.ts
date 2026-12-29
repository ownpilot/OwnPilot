import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ToolRegistry } from '@ownpilot/core/tools';

vi.mock('../../services/tool/permission.js', () => ({
  checkToolPermission: async () => ({ allowed: true }),
}));

import { executeBatchUseTool, executeUseTool } from './meta-executors.js';

const ran = vi.fn(async () => ({ content: 'done' }));
const tools = new ToolRegistry();
for (const name of [
  'update_claw',
  'create_claw',
  'create_trigger',
  'create_workflow',
  'add_task',
  'channel_telegram_send',
]) {
  tools.register(
    { name: `core.${name}`, description: name, parameters: { type: 'object', properties: {} } },
    ran
  );
}
const context = { callId: 'c', userId: 'default', conversationId: 'x' };

const refused: Array<[string, Record<string, unknown>]> = [
  ['update_claw', { claw_id: 'c' }],
  ['core.create_claw', {}],
  ['channel_telegram_send', { message: 'x' }],
  ['create_trigger', { action_type: 'tool', action_payload: { tool: 'update_claw' } }],
  ['create_workflow', { steps: [{ type: 'tool', tool: 'send_channel_message' }] }],
];

describe('a program over MCP', () => {
  beforeEach(() => ran.mockClear());

  it.each(refused)('cannot use %s to reach claws or other people', async (tool_name, args) => {
    const call = { tool_name, arguments: args };
    const single = await executeUseTool(tools, call, context, 'mcp');
    expect(single).toMatchObject({
      isError: true,
      content: expect.stringContaining('not available over MCP'),
    });
    const batch = await executeBatchUseTool(tools, { calls: [call] }, context, 'mcp');
    expect(String(batch.content)).toContain('not available over MCP');
    expect(ran).not.toHaveBeenCalled();
  });

  it('can use other tools, and the chat can use these', async () => {
    await executeUseTool(tools, { tool_name: 'add_task', arguments: {} }, context, 'mcp');
    await executeUseTool(tools, { tool_name: 'update_claw', arguments: {} }, context);
    expect(ran).toHaveBeenCalledTimes(2);
  });
});
