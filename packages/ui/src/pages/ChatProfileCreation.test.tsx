// @vitest-environment happy-dom
import { act } from 'react';
import { MemoryRouter, Route, Routes, useLocation } from 'react-router';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, render } from '../test-harness';
import { AgentsPage } from './AgentsPage';
import { AgentCreatorWizard } from './wizards/AgentCreatorWizard';
import { EditAgentModal } from '../components/EditAgentModal';
import { CreateAgentModal } from '../components/CreateAgentModal';

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  listProfiles: vi.fn(),
  create: vi.fn(),
  get: vi.fn(),
  update: vi.fn(),
  models: vi.fn(),
  generate: vi.fn(),
  success: vi.fn(),
  error: vi.fn(),
}));
vi.mock('../api', async (original) => ({
  ...(await original<Record<string, unknown>>()),
  agentsApi: mocks,
  modelsApi: { list: mocks.models },
  toolsApi: { list: async () => [] },
  providersApi: { list: async () => ({ providers: [] }) },
}));
vi.mock('../api/endpoints/agents', () => ({ agentsApi: mocks }));
vi.mock('../components/ToastProvider', () => ({
  useToast: () => ({ success: mocks.success, error: mocks.error }),
}));
vi.mock('../components/ConfirmDialog', () => ({ useDialog: () => ({ confirm: vi.fn() }) }));
vi.mock('./wizards/ai-helper', () => ({
  aiGenerate: mocks.generate,
  isAiAvailableSync: () => true,
  isAiAvailable: async () => true,
}));
vi.mock('../components/AgentDetailPanel', () => ({ AgentDetailPanel: () => null }));
vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

function Location() {
  const location = useLocation();
  return <output>{location.pathname + location.search}</output>;
}
function mount(path: string) {
  return render(
    <MemoryRouter initialEntries={[path]}>
      <Location />
      <Routes>
        <Route
          path="/wizards/agent"
          element={<AgentCreatorWizard onComplete={vi.fn()} onCancel={vi.fn()} />}
        />
        <Route path="/agents/profiles" element={<AgentsPage />} />
      </Routes>
    </MemoryRouter>
  );
}
function button(container: HTMLElement, text: string) {
  const target = Array.from(container.querySelectorAll('button')).find(
    (item) => item.textContent?.trim() === text
  );
  expect(target, text).toBeTruthy();
  return target!;
}
function change(input: HTMLInputElement | HTMLTextAreaElement, value: string) {
  act(() => {
    Object.getOwnPropertyDescriptor(
      input.tagName === 'TEXTAREA' ? HTMLTextAreaElement.prototype : HTMLInputElement.prototype,
      'value'
    )!.set!.call(input, value);
    input.dispatchEvent(new Event('input', { bubbles: true }));
    input.dispatchEvent(new Event('change', { bubbles: true }));
  });
}
beforeEach(() => {
  vi.resetAllMocks();
  localStorage.clear();
  mocks.list.mockResolvedValue([]);
  mocks.listProfiles.mockResolvedValue({
    items: [],
    total: 0,
    limit: 100,
    offset: 0,
    hasMore: false,
  });
  mocks.models.mockResolvedValue({
    models: [
      {
        id: 'model-1',
        name: 'Configured Model',
        provider: 'configured',
        recommended: true,
        inputPrice: 0,
        outputPrice: 0,
      },
    ],
    configuredProviders: ['configured'],
  });
  mocks.create.mockResolvedValue({
    id: 'new-profile',
    name: 'Review',
    provider: 'configured',
    model: 'model-1',
    tools: [],
  });
  mocks.update.mockResolvedValue({ id: 'profile-1' });
  mocks.get.mockResolvedValue({
    id: 'profile-1',
    name: 'Review',
    systemPrompt: 'Review carefully.',
    provider: 'configured',
    model: 'model-1',
    tools: [],
    config: { temperature: 0, maxTokens: 8192, maxTurns: 25, maxToolCalls: 300 },
  });
});
afterEach(cleanup);

describe('Shared chat profile creation', () => {
  it('opens the canonical form from the saved wizard URL', async () => {
    const container = mount('/wizards/agent');
    await flushAsyncUpdates();
    expect(container.querySelector('output')?.textContent).toBe('/agents/profiles?create=1');
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
  });
  it('supports a creation deep link and preserves other query parameters when closing', async () => {
    const container = mount('/agents/profiles?sort=name&create=1');
    await flushAsyncUpdates();
    expect(container.querySelector('[role="dialog"]')).not.toBeNull();
    act(() => button(container, 'Cancel').click());
    expect(container.querySelector('[role="dialog"]')).toBeNull();
    expect(container.querySelector('output')?.textContent).toBe('/agents/profiles?sort=name');
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it('preserves a saved zero temperature and existing parameter limits when editing', async () => {
    const updated = vi.fn();
    const container = render(
      <EditAgentModal agentId="profile-1" onClose={vi.fn()} onUpdated={updated} />
    );
    await flushAsyncUpdates();
    act(() => button(container, '4. Config').click());
    await act(async () => button(container, 'Save Changes').click());
    expect(mocks.update).toHaveBeenCalledWith(
      'profile-1',
      expect.objectContaining({ temperature: 0, maxTokens: 8192, maxTurns: 25, maxToolCalls: 300 })
    );
    expect(updated).toHaveBeenCalledTimes(1);
  });
  it('keeps persona templates, AI drafting, and advanced parameters in the shared creator', async () => {
    const created = vi.fn();
    mocks.generate.mockResolvedValue('Generated profile instructions.');
    const container = render(<CreateAgentModal onClose={vi.fn()} onCreated={created} />);
    await flushAsyncUpdates();
    change(
      container.querySelector<HTMLInputElement>('input[placeholder="My Assistant"]')!,
      '  Review  '
    );
    act(() => button(container, 'Research Analyst').click());
    expect(container.querySelector('textarea')?.value).toContain('research analyst');
    change(
      container.querySelector<HTMLInputElement>('input[aria-label="Profile purpose"]')!,
      'Review saved tasks.'
    );
    await act(async () => button(container, 'Draft instructions with AI').click());
    expect(mocks.generate).toHaveBeenCalledWith(
      expect.stringContaining('Review saved tasks.'),
      expect.any(AbortSignal)
    );
    expect(container.querySelector('textarea')?.value).toBe('Generated profile instructions.');
    change(container.querySelector<HTMLInputElement>('input[aria-label="Max Tokens"]')!, '16384');
    change(container.querySelector<HTMLInputElement>('input[aria-label="Temperature"]')!, '0');
    change(container.querySelector<HTMLInputElement>('input[aria-label="Max Turns"]')!, '50');
    change(container.querySelector<HTMLInputElement>('input[aria-label="Max Tool Calls"]')!, '300');
    act(() => button(container, '3. Tools').click());
    expect(container.textContent).toContain('global tool settings');
    await act(async () => button(container, 'Create Profile').click());
    expect(mocks.create).toHaveBeenCalledWith(
      expect.objectContaining({
        name: 'Review',
        systemPrompt: 'Generated profile instructions.',
        provider: 'configured',
        model: 'model-1',
        tools: [],
        temperature: 0,
        maxTokens: 16384,
        maxTurns: 50,
        maxToolCalls: 300,
      })
    );
    expect(created).toHaveBeenCalledTimes(1);
  });
  it('does not preselect a recommended model from an unconfigured provider', async () => {
    mocks.models.mockResolvedValue({
      models: [
        { id: 'unavailable', provider: 'unconfigured', name: 'Unavailable', recommended: true },
      ],
      configuredProviders: ['configured'],
    });
    const container = render(<CreateAgentModal onClose={vi.fn()} onCreated={vi.fn()} />);
    await flushAsyncUpdates();
    change(
      container.querySelector<HTMLInputElement>('input[placeholder="My Assistant"]')!,
      'Review'
    );
    act(() => button(container, '3. Tools').click());
    expect(button(container, 'Create Profile').disabled).toBe(true);
    expect(mocks.create).not.toHaveBeenCalled();
  });
  it('keeps failed creation editable and reports the actual error', async () => {
    mocks.create.mockRejectedValue(new Error('Profile storage unavailable'));
    const created = vi.fn();
    const container = render(<CreateAgentModal onClose={vi.fn()} onCreated={created} />);
    await flushAsyncUpdates();
    change(
      container.querySelector<HTMLInputElement>('input[placeholder="My Assistant"]')!,
      'Review'
    );
    act(() => button(container, '3. Tools').click());
    await act(async () => button(container, 'Create Profile').click());
    expect(container.textContent).toContain('Profile storage unavailable');
    expect(created).not.toHaveBeenCalled();
    act(() => button(container, '1. Info').click());
    expect(
      container.querySelector<HTMLInputElement>('input[placeholder="My Assistant"]')?.value
    ).toBe('Review');
  });
});
