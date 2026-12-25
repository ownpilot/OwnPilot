/**
 * Gateway Audit Logger
 *
 * Provides tamper-evident audit logging for all agent activities,
 * tool executions, and system events.
 */

import { join } from 'node:path';
import { createAuditLogger, type AuditLogger, type AuditEventInput } from '@ownpilot/core/audit';
import { getDataPaths } from '../paths/index.js';

// Audit log path will be initialized lazily
let AUDIT_LOG_PATH: string | null = null;

function getAuditLogPath(): string {
  if (!AUDIT_LOG_PATH) {
    const paths = getDataPaths();
    AUDIT_LOG_PATH = join(paths.logs, 'gateway-audit.jsonl');
  }
  return AUDIT_LOG_PATH;
}

// Global audit logger instance
let auditLogger: AuditLogger | null = null;

/**
 * Get or create the audit logger instance
 */
export function getAuditLogger(): AuditLogger {
  if (!auditLogger) {
    auditLogger = createAuditLogger({
      path: getAuditLogPath(),
      minSeverity: 'debug',
      console: process.env.NODE_ENV === 'development',
    });
  }
  return auditLogger;
}

/**
 * Log a chat/completion event
 */
export async function logChatEvent(params: {
  type: 'start' | 'complete' | 'error';
  agentId: string;
  sessionId: string;
  provider: string;
  model: string;
  inputTokens?: number;
  outputTokens?: number;
  durationMs?: number;
  error?: string;
  requestId?: string;
  toolCallCount?: number;
}): Promise<void> {
  const logger = getAuditLogger();

  // Map chat event types to audit event types
  const eventType =
    params.type === 'error'
      ? 'system.error' // Use system.error for chat errors
      : params.type === 'start'
        ? 'message.receive'
        : 'message.send';

  const event: AuditEventInput = {
    type: eventType,
    severity: params.error ? 'error' : 'info',
    actor: {
      type: 'agent',
      id: params.agentId,
    },
    resource: {
      type: 'session',
      id: params.sessionId,
      name: `${params.provider}/${params.model}`,
    },
    outcome: params.error ? 'failure' : 'success',
    details: {
      provider: params.provider,
      model: params.model,
      inputTokens: params.inputTokens,
      outputTokens: params.outputTokens,
      durationMs: params.durationMs,
      toolCallCount: params.toolCallCount,
      error: params.error,
    },
    correlationId: params.requestId,
  };

  await logger.log(event);
}

// Export types
export type { AuditLogger, AuditEventInput };
