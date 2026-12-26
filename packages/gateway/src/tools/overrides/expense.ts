/** Connects the expense tools of core with the database. */

import type { ToolRegistry } from '@ownpilot/core/tools';
import { EXPENSE_TOOLS, executeExpenseTool } from '../expense-tools.js';

/** Call it after registerAllTools(), which registers the tools. */
export function registerExpenseOverrides(tools: ToolRegistry, userId: string): void {
  for (const name of Object.keys(EXPENSE_TOOLS)) {
    // register() refuses names that already exist.
    tools.updateExecutor(name, async (args, context) => {
      const result = await executeExpenseTool(name, args, userId, context.workspaceDir);
      return {
        content: result.success
          ? JSON.stringify(result.result)
          : String(result.error ?? 'Expense operation failed'),
        isError: !result.success,
      };
    });
  }
}
