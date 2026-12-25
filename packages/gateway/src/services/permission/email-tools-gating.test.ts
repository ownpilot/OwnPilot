/**
 * Mail tools must be gated on every path that can run them: the claw/heartbeat
 * gate, the chat/channel approval check and custom-tool sandboxes.
 */
import { describe, expect, it } from 'vitest';
import { isToolCallAllowed } from '@ownpilot/core/tools';
import { DEFAULT_CLAW_AUTONOMY_POLICY } from '@ownpilot/core/services/claw';
import { DEFAULT_AUTONOMY_CONFIG, AutonomyLevel } from '../../autonomy/types.js';
import { assessRisk } from '../../autonomy/risk.js';
import { DefaultPermissionGate } from './gate.js';

const MAIL_TOOLS = ['send_email', 'reply_email', 'delete_email'];
const spellings = MAIL_TOOLS.flatMap((name) => [name, `core.${name}`]);

describe('mail tool gating', () => {
  it.each(spellings)('claws do not run %s freely under the default policy', async (tool) => {
    const decision = await new DefaultPermissionGate().check({
      actorId: 'claw-1',
      tool,
      context: { actorType: 'claw', autonomyPolicy: DEFAULT_CLAW_AUTONOMY_POLICY, args: {} },
    });
    expect(decision.type).not.toBe('allow');
  });

  it.each(spellings)('chat and channels need approval for %s at every level', (tool) => {
    for (const level of [AutonomyLevel.SUPERVISED, AutonomyLevel.AUTONOMOUS, AutonomyLevel.FULL]) {
      const config = {
        ...DEFAULT_AUTONOMY_CONFIG,
        level,
        userId: 'default',
        budgetResetAt: new Date(),
        updatedAt: new Date(),
      };
      const risk = assessRisk('external_communication', tool, {}, {}, config);
      expect(risk.requiresApproval, `level ${level}`).toBe(true);
    }
  });

  it.each(spellings)('custom tools cannot call %s', (tool) => {
    expect(isToolCallAllowed(tool, []).allowed).toBe(false);
  });
});
