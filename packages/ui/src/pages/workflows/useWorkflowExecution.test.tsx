// @vitest-environment happy-dom
import { act } from 'react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { cleanup, render } from '../../test-harness';

const execute = vi.hoisted(() => vi.fn());
vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<object>()),
  workflowsApi: { execute },
}));

import { useWorkflowExecution } from './useWorkflowExecution';

function mountHook() {
  const toast = { success: vi.fn(), error: vi.fn() };
  let hook!: ReturnType<typeof useWorkflowExecution>;
  function Harness() {
    hook = useWorkflowExecution({
      id: 'wf-1',
      workflow: null,
      nodes: [],
      edges: [],
      workflowName: 'w',
      variables: {},
      inputSchema: [],
      isExecuting: false,
      hasUnsavedChanges: false,
      setNodes: vi.fn(),
      setEdges: vi.fn(),
      setIsSaving: vi.fn(),
      setIsExecuting: vi.fn(),
      setIsDryRun: vi.fn(),
      setHasUnsavedChanges: vi.fn(),
      abortRef: { current: null },
      updateNodeData: vi.fn(),
      syncTrigger: vi.fn(),
      toast,
    });
    return null;
  }
  render(<Harness />);
  return { toast, run: () => act(() => hook.handleExecute()) };
}

describe('useWorkflowExecution', () => {
  afterEach(cleanup);

  it.each(['\n\n', ''])('handles the last event of a run that ends with %j', async (end) => {
    execute.mockResolvedValue(
      new Response(`data: ${JSON.stringify({ type: 'error', error: 'node failed' })}${end}`)
    );
    const { toast, run } = mountHook();
    await run();
    expect(toast.error).toHaveBeenCalledWith('node failed');
  });
});
