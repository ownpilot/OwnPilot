/**
 * Automation Domain Route Registration
 *
 * Mounts all automation-related routes: triggers,
 * workflows, autonomy, and execution permissions.
 */

import type { Hono } from 'hono';
import {
  triggersRoutes,
  workflowRoutes,
  autonomyRoutes,
  executionPermissionsRoutes,
  pulseRoutes,
} from '../index.js';

export function registerAutomationRoutes(app: Hono): void {
  // Triggers routes (proactive automation)
  app.route('/api/v1/triggers', triggersRoutes);

  // Workflows (visual DAG tool pipelines)
  app.route('/api/v1/workflows', workflowRoutes);

  // Autonomy routes (risk assessment, approvals)
  app.route('/api/v1/autonomy', autonomyRoutes);

  // Execution Permissions (granular code execution security)
  app.route('/api/v1/execution-permissions', executionPermissionsRoutes);

  // Pulse Engine routes (soul + claw monitoring)
  app.route('/api/v1/pulse', pulseRoutes);
}
