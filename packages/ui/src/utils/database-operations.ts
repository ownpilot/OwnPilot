/** The database page and the backup wizard start work on the server and follow it with these. */

import { systemApi } from '../api';

const POLL_MS = 1000;

/** Follow the running operation to its end. Null when `isCurrent` says that nobody waits for it. */
export async function followDatabaseOperation(
  adminKey: string | undefined,
  onOutput: (lines: string[]) => void = () => {},
  isCurrent: () => boolean = () => true
): Promise<{ ok: boolean; error?: string } | null> {
  for (;;) {
    const status = await systemApi.databaseOperationStatus(adminKey);
    if (!isCurrent()) return null;
    onOutput(status.output ?? []);
    if (!status.isRunning) {
      const ok = status.lastResult === 'success';
      return ok ? { ok } : { ok, error: status.lastError ?? 'The operation failed' };
    }
    await new Promise((resolve) => setTimeout(resolve, POLL_MS));
    if (!isCurrent()) return null;
  }
}
