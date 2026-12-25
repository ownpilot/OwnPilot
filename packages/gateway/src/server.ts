/**
 * Server entry point (`node dist/server.js`). The startup itself is in boot.ts.
 */

import { startGateway } from './boot.js';
import { getLog } from './services/log.js';
import { getErrorMessage } from './utils/common.js';

startGateway().catch((err) => {
  getLog('Server').error('Fatal: server startup failed', {
    error: getErrorMessage(err),
    stack: err instanceof Error ? err.stack : undefined,
  });
  process.exit(1);
});
