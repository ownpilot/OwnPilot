/**
 * Database Schema Migration Routes
 *
 * POST /migrate-schema - Force run schema migrations
 */

import { Hono } from 'hono';
import { apiResponse, apiError, ERROR_CODES, getErrorMessage } from '../helpers.js';
import { getAdapter } from '../../db/adapters/index.js';
import { operationStatus, setOperationStatus } from './shared.js';

export const schemaRoutes = new Hono();

/**
 * Force run schema migrations
 * Useful when schema has been updated but database already exists
 */
schemaRoutes.post('/migrate-schema', async (c) => {
  if (operationStatus.isRunning) {
    return apiError(
      c,
      {
        code: ERROR_CODES.OPERATION_IN_PROGRESS,
        message: `A ${operationStatus.operation} operation is already in progress`,
      },
      409
    );
  }

  try {
    const adapter = await getAdapter();

    if (!adapter.isConnected()) {
      throw new Error('Not connected');
    }

    setOperationStatus({
      isRunning: true,
      operation: 'migrate',
      lastRun: new Date().toISOString(),
      output: [],
    });

    // Import schema and run migrations
    const { initializeSchema } = await import('../../db/schema/index.js');

    operationStatus.output?.push('Running schema initialization and migrations...');

    await initializeSchema(async (sql: string) => adapter.exec(sql));

    operationStatus.output?.push('Schema migrations completed successfully');
    operationStatus.isRunning = false;
    operationStatus.lastResult = 'success';

    return apiResponse(c, {
      message: 'Schema migrations completed successfully',
      output: operationStatus.output,
    });
  } catch (err) {
    operationStatus.isRunning = false;
    operationStatus.lastResult = 'failure';
    operationStatus.lastError = getErrorMessage(err, 'Migration failed');
    operationStatus.output?.push(`Migration failed: ${operationStatus.lastError}`);

    return apiError(
      c,
      {
        code: ERROR_CODES.MIGRATION_FAILED,
        message: getErrorMessage(err, 'Schema migration failed'),
      },
      500
    );
  }
});
