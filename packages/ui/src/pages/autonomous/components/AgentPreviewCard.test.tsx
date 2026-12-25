// @vitest-environment happy-dom
import { afterEach, describe, expect, it } from 'vitest';
import { cleanup, render } from '../../../test-harness';
import { AgentPreviewCard } from './AgentPreviewCard';
afterEach(cleanup);
describe('Profile proposal preview', () => {
  it('shows actual spending limits without presenting generated cost claims as measurements', () => {
    const config = {
      kind: 'soul' as const,
      name: 'Review',
      emoji: 'R',
      role: 'Reviewer',
      mission: 'Review notes.',
      estimatedCost: '$999/day',
    };
    const container = render(<AgentPreviewCard config={config} />);
    expect(container.textContent).toContain('Spending limit');
    expect(container.textContent).not.toContain('$999/day');
  });
  it('does not describe a disabled profile as scheduled', () => {
    const container = render(
      <AgentPreviewCard
        config={{
          kind: 'soul',
          name: 'Review',
          emoji: 'R',
          role: 'Reviewer',
          mission: 'Review notes.',
          heartbeatEnabled: false,
          heartbeatInterval: '0 9 * * *',
        }}
      />
    );
    expect(container.textContent).toContain('Schedule disabled');
  });
});
