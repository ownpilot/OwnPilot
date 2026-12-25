import { describe, expect, it } from 'vitest';
import { fromSoul } from './types';
import type { AgentSoul } from '../../api/endpoints/souls';

describe('Scheduled profile readiness', () => {
  const soul = {
    agentId: 'legacy',
    identity: { name: 'Legacy profile' },
    purpose: { mission: 'Daily briefing' },
    heartbeat: { enabled: true, checklist: [] },
    relationships: {},
  } as unknown as AgentSoul;
  it('identifies enabled profiles with no configured tasks as needing setup', () => {
    expect(fromSoul(soul, []).status).toBe('needs_setup');
  });
  it('keeps disabled profiles idle', () => {
    expect(fromSoul({ ...soul, heartbeat: { ...soul.heartbeat, enabled: false } }, []).status).toBe(
      'idle'
    );
  });
});
