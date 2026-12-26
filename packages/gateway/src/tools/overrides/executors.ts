/** Puts the executors of the gateway in the place of those of core. */

import type { ToolContext, ToolRegistry } from '@ownpilot/core/tools';
import { getErrorMessage } from '../../utils/common.js';

export type ExecutorTable = Record<
  string,
  (args: Record<string, unknown>, context: ToolContext) => Promise<object>
>;

/** An executor returns the content of its result, or throws what the model should read. */
export function replaceExecutors(tools: ToolRegistry, executors: ExecutorTable): void {
  for (const [name, execute] of Object.entries(executors)) {
    tools.updateExecutor(name, async (args, context) => {
      try {
        context.signal?.throwIfAborted();
        return { content: { success: true, ...(await execute(args, context)) }, isError: false };
      } catch (error) {
        return { content: { error: getErrorMessage(error) }, isError: true };
      }
    });
  }
}
