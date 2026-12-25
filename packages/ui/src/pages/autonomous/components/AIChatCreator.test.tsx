// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, flushAsyncUpdates, render } from '../../../test-harness';
import { AIChatCreator } from './AIChatCreator';

const mocks = vi.hoisted(() => ({
  send: vi.fn(),
  generateStream: vi.fn(),
  deploy: vi.fn(),
  list: vi.fn(),
  create: vi.fn(),
  update: vi.fn(),
  settings: vi.fn(),
}));
vi.mock('../../../api/endpoints/chat', () => ({ chatApi: mocks }));
vi.mock('../../../api/endpoints/agents', () => ({ agentsApi: mocks }));
vi.mock('../../../api/endpoints/settings', () => ({ settingsApi: { get: mocks.settings } }));
vi.mock('../../../api/endpoints/extensions', () => ({ extensionsApi: { list: async () => [] } }));
vi.mock('../../../api/endpoints/souls', () => ({ soulsApi: { deploy: mocks.deploy } }));
vi.mock('../../../components/ToastProvider', () => ({
  useToast: () => ({ success: vi.fn(), error: vi.fn() }),
}));
vi.mock('../../../components/MarkdownContent', () => ({
  MarkdownContent: ({ content }: { content: string }) => <p>{content}</p>,
}));
vi.mock('../../../components/icons', async () => {
  const { createIconStubs } = await import('../../../test-harness');
  return createIconStubs();
});

const proposal = {
  kind: 'soul',
  name: 'Task review',
  emoji: 'T',
  role: 'Reviewer',
  personality: 'Concise',
  mission: 'Review saved tasks.',
  tools: [],
  skills: [],
  heartbeatInterval: '',
  heartbeatEnabled: false,
};
beforeEach(() => {
  vi.clearAllMocks();
  mocks.list.mockResolvedValue([]);
  mocks.create.mockResolvedValue({ id: 'hidden-designer' });
  mocks.settings.mockRejectedValue(new Error('Settings unavailable'));
  mocks.deploy.mockResolvedValue({ agentId: 'profile-1' });
  const respond = async () => {
    const content = '```json\n' + JSON.stringify(proposal) + '\n```';
    return new Response(
      'data: ' +
        JSON.stringify({ delta: content }) +
        '\n\ndata: ' +
        JSON.stringify({ done: true, content }) +
        '\n\n'
    );
  };
  mocks.send.mockImplementation(respond);
  mocks.generateStream.mockImplementation(respond);
});
afterEach(cleanup);

async function send(container: HTMLElement) {
  const input = container.querySelector('textarea')!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype, 'value')!.set!.call(
      input,
      'Review my saved tasks'
    );
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
  await act(async () =>
    container.querySelector<HTMLButtonElement>('button[title="Send"]')!.click()
  );
  await flushAsyncUpdates();
}

describe('AI profile designer', () => {
  it('opens without creating or updating a persistent agent', async () => {
    render(<AIChatCreator onCreated={vi.fn()} onClose={vi.fn()} />);
    await flushAsyncUpdates();
    expect(mocks.create).not.toHaveBeenCalled();
    expect(mocks.update).not.toHaveBeenCalled();
    expect(mocks.list).not.toHaveBeenCalled();
  });

  it('uses isolated generation and creates only the reviewed profile with server model defaults', async () => {
    const created = vi.fn();
    const container = render(<AIChatCreator onCreated={created} onClose={vi.fn()} />);
    await flushAsyncUpdates();
    await send(container);
    expect(mocks.generateStream).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining('Review my saved tasks'),
        systemPrompt: expect.stringContaining('scheduled task profiles'),
      }),
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
    expect(mocks.send).not.toHaveBeenCalled();
    const buttons = Array.from(container.querySelectorAll('button')).filter(
      (button) => button.textContent === 'Create This Profile'
    );
    expect(buttons).toHaveLength(1);
    expect(mocks.deploy).not.toHaveBeenCalled();
    await act(async () => buttons[0]!.click());
    expect(mocks.deploy).toHaveBeenCalledWith(
      expect.objectContaining({
        identity: expect.objectContaining({ name: 'Task review' }),
        autonomy: expect.objectContaining({ allowedActions: [] }),
        heartbeat: expect.objectContaining({ enabled: false }),
      })
    );
    expect(mocks.deploy.mock.calls[0]![0]).not.toHaveProperty('provider');
    expect(mocks.deploy.mock.calls[0]![0]).not.toHaveProperty('model');
    expect(created).toHaveBeenCalledTimes(1);
  });

  it('cancels pending generation when the designer unmounts', async () => {
    let requestSignal: AbortSignal | undefined;
    const pending = (_: unknown, options: { signal: AbortSignal }) => {
      requestSignal = options.signal;
      return new Promise<Response>((_resolve, reject) =>
        options.signal.addEventListener(
          'abort',
          () => reject(new DOMException('Aborted', 'AbortError')),
          { once: true }
        )
      );
    };
    mocks.send.mockImplementation(pending);
    mocks.generateStream.mockImplementation(pending);
    const container = render(<AIChatCreator onCreated={vi.fn()} onClose={vi.fn()} />);
    await flushAsyncUpdates();
    await send(container);
    expect(requestSignal?.aborted).toBe(false);
    cleanup();
    expect(requestSignal?.aborted).toBe(true);
    await flushAsyncUpdates();
  });
});
