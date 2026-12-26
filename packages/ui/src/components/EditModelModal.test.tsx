// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { MergedModel } from '../api';
import { cleanup, flushAsyncUpdates, render } from '../test-harness';
import { EditModelModal } from './EditModelModal';

const model: MergedModel = {
  providerId: 'openai',
  providerName: 'OpenAI',
  modelId: 'gpt',
  displayName: 'GPT',
  capabilities: ['chat', 'vision'],
  pricingInput: 0,
  pricingOutput: 2.5,
  contextWindow: 128000,
  isEnabled: true,
  isCustom: false,
  hasOverride: false,
  isConfigured: true,
  source: 'builtin',
};

describe('EditModelModal', () => {
  const onSave = vi.fn(async () => {});
  const onClose = vi.fn();
  let container: HTMLElement;

  beforeEach(() => {
    vi.clearAllMocks();
    container = render(
      <EditModelModal
        model={model}
        capabilities={[{ id: 'vision', name: 'Vision', description: '' }]}
        onSave={onSave}
        onClose={onClose}
      />
    );
  });
  afterEach(cleanup);

  function type(index: number, text: string) {
    // name, input price, output price, context window, max output
    const field = container.querySelectorAll('input')[index]!;
    act(() => {
      Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(field, text);
      field.dispatchEvent(new Event('input', { bubbles: true }));
    });
  }
  async function click(text: string) {
    const button = [...container.querySelectorAll('button')].find(
      (candidate) => candidate.textContent?.trim() === text
    )!;
    act(() => button.click());
    await flushAsyncUpdates();
  }

  it('saves only what was changed', async () => {
    type(4, '4096');
    await click('Save Changes');
    expect(onSave).toHaveBeenCalledWith(model, { maxOutput: 4096 });
  });

  it('sends null for a cleared field, which brings the default back', async () => {
    type(0, '');
    type(2, '');
    type(3, '');
    await click('Save Changes');
    expect(onSave).toHaveBeenCalledWith(model, {
      displayName: null,
      pricingOutput: null,
      contextWindow: null,
    });
  });

  it('sends the capabilities when one was switched', async () => {
    await click('Vision');
    await click('Save Changes');
    expect(onSave).toHaveBeenCalledWith(model, { capabilities: ['chat'] });
  });

  it('closes without saving when nothing was changed', async () => {
    await click('Save Changes');
    expect(onSave).not.toHaveBeenCalled();
    expect(onClose).toHaveBeenCalled();
  });
});
