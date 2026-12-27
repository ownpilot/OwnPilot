/**
 * What the assistant may do in a turn that has text of somebody else in its prompt, such as the
 * body of a webhook. Such text can try to give orders, so nothing here sends data out, changes or
 * deletes what is there, or writes memories, which later turns would trust.
 */

import { governedCalls, toolArgs, toolBaseName } from './tool-calls.js';

export const TOOLS_WITH_OUTSIDE_DATA: ReadonlySet<string> = new Set([
  'search_tools',
  'get_tool_help',
  'get_current_datetime',
  'get_current_time',
  'calculate',
  'list_tasks',
  'add_task',
  'batch_add_tasks',
  'list_notes',
  'add_note',
  'list_calendar_events',
  'add_calendar_event',
  'list_contacts',
  'list_bookmarks',
  'add_bookmark',
  'query_expenses',
  'expense_summary',
  'add_expense',
  'list_goals',
  'search_memories',
  'list_memories',
  'list_custom_tables',
  'describe_custom_table',
  'list_custom_records',
  'search_custom_records',
  'add_custom_record',
  'send_user_notification',
]);

/** Why the call is refused, or undefined when all that it runs is in the list. */
export async function refusedWithOutsideData(call: {
  name: string;
  arguments: string;
}): Promise<string | undefined> {
  const calls = await governedCalls(call.name, toolArgs(call.arguments));
  // A tool with another namespace is not one of ours, whatever its last part says.
  const isListed = (name: string) =>
    TOOLS_WITH_OUTSIDE_DATA.has(name.replace(/^core(\.|__)/, '')) &&
    TOOLS_WITH_OUTSIDE_DATA.has(toolBaseName(name));
  const refused = calls?.find(({ name }) => !isListed(name));
  if (calls && !refused) return undefined;
  return `Tool "${refused?.name ?? call.name}" is not available here, because this message has data from outside in it. A workflow can do it.`;
}
