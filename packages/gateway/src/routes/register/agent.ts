/**
 * Agent Domain Route Registration
 *
 * Mounts all agent-related routes: core agents, souls,
 * claws and audit.
 */

import type { Hono } from 'hono';
import {
  agentRoutes,
  chatRoutes,
  soulRoutes,
  agentCommandCenterRoutes,
  debugRoutes,
  auditRoutes,
  clawRoutes,
} from '../index.js';

export function registerAgentRoutes(app: Hono): void {
  app.route('/api/v1/agents', agentRoutes);
  app.route('/api/v1/chat', chatRoutes);

  // Souls
  app.route('/api/v1/souls', soulRoutes);

  // Agent Command Center (unified control for all agents)
  app.route('/api/v1/agent-command', agentCommandCenterRoutes);

  // Audit & Debug
  app.route('/api/v1/audit', auditRoutes);
  app.route('/api/v1/debug', debugRoutes);

  // Claws (unified autonomous agent runtime)
  app.route('/api/v1/claws', clawRoutes);
}
