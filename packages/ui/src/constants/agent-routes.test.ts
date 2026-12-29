import { describe, expect, it } from 'vitest';
import { agentContextPath, agentRoute } from './agent-routes';

describe('agent workspace compatibility', () => {
  it.each([
    ['/claws', '?claw=existing', '/agents/runners?claw=existing#history'],
    ['/coding-agents', '?session=old', '/agents/code?session=old#history'],
    [
      '/autonomous',
      '?tab=messages&agentId=old',
      '/agents/profiles/scheduled?tab=messages&agentId=old#history',
    ],
    ['/autonomous', '?tab=home', '/agents/profiles/scheduled?tab=home#history'],
    ['/autonomous', '?tab=plans', '/workflows?tab=plans#history'],
    ['/autonomous/agent/existing', '', '/agents/profiles/existing#history'],
  ])('preserves old destination data for %s', (path, query, expected) => {
    expect(agentRoute(path, query, '#history')).toBe(expected);
  });
  it('keeps runtime context attached after consolidation', () => {
    expect(agentContextPath('/agents/code')).toBe('/coding-agents');
    expect(agentContextPath('/agents/runners')).toBe('/claws');
  });
});
