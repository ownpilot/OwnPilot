// @vitest-environment happy-dom

/**
 * useWorkflowNodes.syncTrigger — must not create a second trigger for a workflow whose trigger
 * node lacks `triggerId` (round 76, F764: handleSave persists nodes before the id is assigned,
 * so every save after a reload POSTed another trigger and the workflow fired twice).
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act, createElement } from 'react';
import { createRoot, type Root } from 'react-dom/client';

const api = vi.hoisted(() => ({
  post: vi.fn(),
  list: vi.fn(),
  update: vi.fn(),
}));

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  apiClient: { post: api.post },
  triggersApi: { list: api.list, update: api.update },
}));

import { useWorkflowNodes } from './useWorkflowNodes';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

let root: Root | null = null;

afterEach(() => {
  if (root) act(() => root!.unmount());
  root = null;
});

beforeEach(() => {
  api.post.mockReset().mockResolvedValue({ id: 'trg_new' });
  api.list.mockReset().mockResolvedValue({ triggers: [] });
  api.update.mockReset().mockResolvedValue({});
});

function mountHook(updateNodeData = vi.fn()) {
  const ref: { current: ReturnType<typeof useWorkflowNodes> | null } = { current: null };
  function Harness() {
    ref.current = useWorkflowNodes({
      nodes: [],
      setNodes: vi.fn(),
      setSelectedNodeId: vi.fn(),
      setHasUnsavedChanges: vi.fn(),
      nodeIdCounter: { current: 0 },
      pushHistory: vi.fn(),
      updateNodeData,
      toast: { warning: vi.fn(), success: vi.fn() },
    });
    return null;
  }
  root = createRoot(document.createElement('div'));
  act(() => root!.render(createElement(Harness)));
  return { ref, updateNodeData };
}

const schedule = { triggerType: 'schedule' as const, label: 'T', cron: '0 8 * * *' };

describe('useWorkflowNodes.syncTrigger', () => {
  it('adopts the trigger already linked to the workflow instead of creating a duplicate', async () => {
    api.list.mockResolvedValue({
      triggers: [
        { id: 'trg_other', action: { type: 'workflow', payload: { workflowId: 'wf_2' } } },
        { id: 'trg_mine', action: { type: 'workflow', payload: { workflowId: 'wf_1' } } },
      ],
    });
    const { ref, updateNodeData } = mountHook();
    await act(() => ref.current!.syncTrigger('wf_1', 'Daily', schedule, 'node_1'));

    expect(api.post).not.toHaveBeenCalled();
    expect(api.update).toHaveBeenCalledWith(
      'trg_mine',
      expect.objectContaining({ type: 'schedule' })
    );
    expect(updateNodeData).toHaveBeenCalledWith('node_1', { triggerId: 'trg_mine' });
  });

  it('creates a trigger when none is linked to the workflow', async () => {
    const { ref, updateNodeData } = mountHook();
    await act(() => ref.current!.syncTrigger('wf_1', 'Daily', schedule, 'node_1'));

    expect(api.post).toHaveBeenCalledTimes(1);
    expect(updateNodeData).toHaveBeenCalledWith('node_1', { triggerId: 'trg_new' });
  });

  it('falls back to creating when the lookup fails', async () => {
    api.list.mockRejectedValue(new Error('offline'));
    const { ref } = mountHook();
    await act(() => ref.current!.syncTrigger('wf_1', 'Daily', schedule, 'node_1'));

    expect(api.post).toHaveBeenCalledTimes(1);
  });

  it('updates the known trigger directly without a lookup', async () => {
    const { ref, updateNodeData } = mountHook();
    await act(() =>
      ref.current!.syncTrigger('wf_1', 'Daily', { ...schedule, triggerId: 'trg_known' }, 'node_1')
    );

    expect(api.list).not.toHaveBeenCalled();
    expect(api.update).toHaveBeenCalledWith('trg_known', expect.anything());
    expect(updateNodeData).not.toHaveBeenCalled();
  });
});
