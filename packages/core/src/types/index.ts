/**
 * Core types for OwnPilot
 * @packageDocumentation
 */

// Result pattern
export {
  type Result,
  ok,
  err,
  unwrap,
  unwrapOr,
  mapResult,
  mapError,
  andThen,
  fromPromise,
  fromThrowable,
  combine,
  isOk,
  isErr,
} from './result.js';

// Branded types
export {
  type Brand,
  type PluginId,
  type AuditEventId,
  type ToolId,
  createPluginId,
  createAuditEventId,
  createToolId,
  unsafeToolId,
} from './branded.js';

// Error classes
export {
  AppError,
  ValidationError,
  NotFoundError,
  TimeoutError,
  InternalError,
  PluginError,
} from './errors.js';

// Utility types
export { sleep, withTimeout } from './utility.js';

// Execution permission types (re-exported from agent/types.ts for granular imports)
export type { ExecutionPermissions, PermissionMode } from '../agent/types.js';
export { DEFAULT_EXECUTION_PERMISSIONS } from '../agent/types.js';
