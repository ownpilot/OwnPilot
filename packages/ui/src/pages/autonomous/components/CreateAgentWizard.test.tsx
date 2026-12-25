// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, render } from '../../../test-harness';
import { CreateAgentWizard } from './CreateAgentWizard';
import { AGENT_TEMPLATES } from '../data/agent-templates';

const { deploy, settings } = vi.hoisted(() => ({ deploy: vi.fn(), settings: vi.fn() }));
vi.mock('../../../api/endpoints/souls', () => ({
  soulsApi: { deploy },
  crewsApi: { deploy: vi.fn() },
}));
vi.mock('../../../api/endpoints/settings', () => ({ settingsApi: { get: settings } }));
vi.mock('../../../components/ToastProvider', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock('./SkillSelector', () => ({ SkillSelector: () => null }));
vi.mock('../../../components/icons', async () => {
  const { createIconStubs } = await import('../../../test-harness');
  return createIconStubs();
});
beforeEach(() => {
  deploy.mockReset().mockResolvedValue({ agentId: 'new-profile' });
  settings.mockReset().mockResolvedValue({
    defaultProvider: 'configured-provider',
    defaultModel: 'configured-model',
  });
});
afterEach(cleanup);

async function confirm(template = AGENT_TEMPLATES[0]!) {
  const container = render(
    <CreateAgentWizard prefilledTemplate={template} onClose={vi.fn()} onCreated={vi.fn()} />
  );
  const button = Array.from(container.querySelectorAll('button')).find((button) =>
    /Create (Agent|Profile)/.test(button.textContent ?? '')
  )!;
  await act(async () => button.click());
  await flushAsyncUpdates();
  expect(deploy).toHaveBeenCalledTimes(1);
  return deploy.mock.calls[0]![0];
}

describe('Profile creation contract', () => {
  it('does not turn an unscheduled template into a recurring background job', async () => {
    const input = await confirm({ ...AGENT_TEMPLATES[0]!, heartbeatInterval: '' });
    expect(input.heartbeat.enabled).toBe(false);
  });
  it('preserves an explicitly empty tool permission list', async () => {
    const input = await confirm({ ...AGENT_TEMPLATES[0]!, tools: [] });
    expect(input.autonomy.allowedActions).toEqual([]);
  });
  it('lets the gateway resolve the configured model instead of pinning a client fallback', async () => {
    const input = await confirm();
    expect(input.provider).toBeUndefined();
    expect(input.model).toBeUndefined();
    expect(settings).not.toHaveBeenCalled();
  });
});
