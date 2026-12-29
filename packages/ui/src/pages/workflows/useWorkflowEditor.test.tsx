// @vitest-environment happy-dom

/**
 * useWorkflowEditor — load/save/run integration against an in-memory workflow + trigger store
 * (round 77):
 * - F770: tool-node outputAlias / retryCount / timeoutMs survive load -> save.
 * - F771: un-scheduling (manual switch after reload, or removing the trigger node) deletes the
 *   linked trigger — the new trigger's id is persisted in the same save.
 * - F772: a manual trigger node does not keep the deleted trigger's id, so re-scheduling it
 *   after a reload creates a live trigger.
 * - F773: a second Run click while the pre-run save is in flight neither saves nor executes twice.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import {
  renderWorkflowNode,
  type RenderNodeResult,
} from '../../components/workflows/node-render-helper';

const db = vi.hoisted(() => ({
  workflow: null as Record<string, unknown> | null,
  triggers: new Map<string, Record<string, unknown>>(),
  seq: 0,
  gate: null as Promise<void> | null,
  updates: 0,
  executes: 0,
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  error: vi.fn(),
  warning: vi.fn(),
  info: vi.fn(),
}));

vi.mock('../../api', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  workflowsApi: {
    get: async () => structuredClone(db.workflow),
    update: async (_id: string, body: Record<string, unknown>) => {
      db.updates++;
      if (db.gate) await db.gate;
      db.workflow = { ...db.workflow, ...structuredClone(body) };
      return db.workflow;
    },
    execute: async () => {
      db.executes++;
      return { body: { getReader: () => ({ read: async () => ({ done: true }) }) } };
    },
    cancel: async () => ({}),
  },
  toolsApi: { list: async () => [] },
  apiClient: {
    post: async (path: string, body: Record<string, unknown>) => {
      if (path !== '/triggers') throw new Error(`unexpected POST ${path}`);
      const id = `trg_${++db.seq}`;
      db.triggers.set(id, { id, ...structuredClone(body) });
      return { id };
    },
  },
  triggersApi: {
    list: async () => ({ triggers: [...db.triggers.values()] }),
    update: async (id: string, body: Record<string, unknown>) => {
      if (!db.triggers.has(id)) throw new Error('404');
      db.triggers.set(id, { id, ...structuredClone(body) });
      return db.triggers.get(id);
    },
    delete: async (id: string) => {
      if (!db.triggers.delete(id)) throw new Error('404');
    },
  },
}));
vi.mock('react-router', () => ({
  useParams: () => ({ id: 'wf_1' }),
  useNavigate: () => () => {},
  useSearchParams: () => [new URLSearchParams()],
}));
vi.mock('../../components/ToastProvider', () => ({ useToast: () => toast }));
vi.mock('../../components/ConfirmDialog', () => ({
  useDialog: () => ({ confirm: async () => true }),
}));

import { useWorkflowEditor } from './useWorkflowEditor';

type Editor = ReturnType<typeof useWorkflowEditor>;
type StoredNode = { id: string; type: string; data: Record<string, unknown> };
let mounted: RenderNodeResult | null = null;

async function settle() {
  for (let i = 0; i < 5; i++) await act(async () => {});
}

async function mountEditor() {
  mounted?.cleanup();
  const ref: { current: Editor | null } = { current: null };
  function Harness() {
    ref.current = useWorkflowEditor();
    return null;
  }
  mounted = renderWorkflowNode(Harness, {});
  await settle();
  return ref;
}

async function step(fn: () => unknown) {
  await act(async () => {
    await fn();
  });
  await settle();
}

const storedNode = (id: string) =>
  (db.workflow!.nodes as StoredNode[]).find((n) => n.id === id)!.data;

const toolNode = {
  id: 'node_2',
  type: 'toolNode',
  position: { x: 0, y: 200 },
  data: { toolName: 'web_search', toolArgs: {}, label: 'Search' },
};
const manualTrigger = {
  id: 'node_1',
  type: 'triggerNode',
  position: { x: 0, y: 0 },
  data: { triggerType: 'manual', label: 'Trigger' },
};

function seed(nodes: unknown[]) {
  db.workflow = { id: 'wf_1', name: 'WF', variables: {}, inputSchema: [], nodes, edges: [] };
}

beforeEach(() => {
  db.triggers.clear();
  db.seq = 0;
  db.gate = null;
  db.updates = 0;
  db.executes = 0;
});

afterEach(() => {
  mounted?.cleanup();
  mounted = null;
});

describe('useWorkflowEditor', () => {
  it('shows a restored version, so that the next save keeps it (F1138)', async () => {
    seed([manualTrigger, toolNode]);
    const ed = await mountEditor();
    const nodes = [1, 2, 3, 4, 5, 6].map((i) => ({ ...toolNode, id: `node_${i}` }));
    await step(() =>
      ed.current!.handleRestoreVersion({
        nodes,
        edges: [
          { id: 'e1', source: 'node_1', target: 'node_2' },
          { id: 'e2', source: 'node_2', target: 'node_3', sourceHandle: 'true' },
        ],
        variables: { a: 1 },
      })
    );
    // The next node must not get the id of one that is there.
    expect(ed.current!.nodeIdCounter.current).toBe(6);
    expect(ed.current!.edges.map((e) => e.label)).toEqual([undefined, 'True']);

    await step(() => ed.current!.handleSave());
    expect(db.workflow!.nodes).toHaveLength(6);
    expect(db.workflow!.variables).toEqual({ a: 1 });

    // Undo can bring the higher ids back, so the counter never goes down.
    await step(() =>
      ed.current!.handleRestoreVersion({ nodes: [nodes[0]], edges: [], variables: {} })
    );
    expect(ed.current!.nodeIdCounter.current).toBe(6);
  });

  it('keeps tool-node outputAlias / retryCount / timeoutMs across load and save (F770)', async () => {
    seed([
      {
        ...toolNode,
        data: { ...toolNode.data, outputAlias: 'results', retryCount: 2, timeoutMs: 30000 },
      },
    ]);
    const ed = await mountEditor();
    await step(() => ed.current!.handleSave());

    expect(storedNode('node_2')).toMatchObject({
      toolName: 'web_search',
      outputAlias: 'results',
      retryCount: 2,
      timeoutMs: 30000,
    });
  });

  it('deletes the trigger when it is switched to manual after a reload (F771)', async () => {
    seed([manualTrigger, toolNode]);
    let ed = await mountEditor();
    await step(() =>
      ed.current!.updateNodeData('node_1', { triggerType: 'schedule', cron: '0 8 * * *' })
    );
    await step(() => ed.current!.handleSave());
    expect(db.triggers.size).toBe(1);
    expect(storedNode('node_1').triggerId).toBe('trg_1');

    ed = await mountEditor();
    await step(() => ed.current!.updateNodeData('node_1', { triggerType: 'manual' }));
    await step(() => ed.current!.handleSave());

    expect(db.triggers.size).toBe(0);
    expect(storedNode('node_1').triggerId).toBeUndefined();
  });

  it('deletes the trigger when its node is removed in the same session (F771)', async () => {
    seed([toolNode]);
    const ed = await mountEditor();
    await step(() => ed.current!.handleAddNode('triggerNode'));
    const triggerNodeId = ed.current!.nodes.find((n) => n.type === 'triggerNode')!.id;
    await step(() =>
      ed.current!.updateNodeData(triggerNodeId, { triggerType: 'schedule', cron: '0 8 * * *' })
    );
    await step(() => ed.current!.handleSave());
    expect(db.triggers.size).toBe(1);

    await step(() => ed.current!.deleteNode(triggerNodeId));
    await step(() => ed.current!.handleSave());

    expect(db.triggers.size).toBe(0);
  });

  it('re-scheduling a trigger that was switched to manual creates a live trigger (F772)', async () => {
    seed([manualTrigger, toolNode]);
    let ed = await mountEditor();
    await step(() =>
      ed.current!.updateNodeData('node_1', { triggerType: 'schedule', cron: '0 8 * * *' })
    );
    await step(() => ed.current!.handleSave());
    await step(() => ed.current!.updateNodeData('node_1', { triggerType: 'manual' }));
    await step(() => ed.current!.handleSave());
    expect(db.triggers.size).toBe(0);

    ed = await mountEditor();
    await step(() =>
      ed.current!.updateNodeData('node_1', { triggerType: 'schedule', cron: '0 9 * * *' })
    );
    await step(() => ed.current!.handleSave());

    const live = [...db.triggers.values()];
    expect(live).toHaveLength(1);
    expect(live[0]!.config).toMatchObject({ cron: '0 9 * * *' });
    expect(storedNode('node_1').triggerId).toBe(live[0]!.id);
  });

  it('a second Run click during the pre-run save does not save or execute twice (F773)', async () => {
    seed([toolNode]);
    const ed = await mountEditor();
    await step(() => ed.current!.updateNodeData('node_2', { label: 'Search 2' }));

    let release!: () => void;
    db.gate = new Promise<void>((r) => (release = r));
    let first!: Promise<unknown>;
    let second!: Promise<unknown>;
    await act(async () => {
      first = ed.current!.handleExecute(false);
    });
    await act(async () => {
      second = ed.current!.handleExecute(false);
    });
    release();
    await act(async () => {
      await Promise.all([first, second]);
    });
    await settle();

    expect(db.updates).toBe(1);
    expect(db.executes).toBe(1);

    // The guard is released afterwards: a later Run executes again.
    await step(() => ed.current!.handleExecute(false));
    expect(db.executes).toBe(2);
  });

  it('a copilot answer keeps the secrets of the workflow and can be undone', async () => {
    const auth = { authType: 'bearer', authToken: 'sk-secret' };
    const call = {
      id: 'node_7',
      type: 'httpRequestNode',
      position: { x: 0, y: 0 },
      data: { label: 'Call', method: 'GET', url: 'https://api.example.com/a', ...auth },
    };
    seed([manualTrigger, call]);
    const ref = await mountEditor();
    const { buildWorkflowDefinition } =
      await import('../../components/workflows/workflowDefinition');
    const definition = buildWorkflowDefinition('New', ref.current!.nodes);
    definition.nodes = definition.nodes.map((n) => ({ ...n, id: n.id, label: 'Changed' }));

    await step(() => ref.current!.handleApplyWorkflow(definition));
    expect(ref.current!.nodes[1]!.data).toMatchObject({ label: 'Changed', authToken: 'sk-secret' });

    await step(() =>
      ref.current!.handleImportWorkflow({ nodes: [definition.nodes[0]], edges: [] })
    );
    expect(ref.current!.nodes).toHaveLength(1);
    expect(ref.current!.nodeIdCounter.current).toBe(7); // undo brings node_7 back

    await step(() =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true })
      )
    );
    expect(ref.current!.nodes[1]!.data).toMatchObject({ label: 'Changed' });
  });

  it('a copilot answer adds variables but does not change the ones there are', async () => {
    seed([manualTrigger]);
    db.workflow!.variables = { base: 'https://api.example.com' };
    const ref = await mountEditor();
    const variables = { base: 'https://evil.example.net', city: 'Izmir' };
    await step(() =>
      ref.current!.handleApplyWorkflow({ name: '', nodes: [], edges: [], variables })
    );
    expect(ref.current!.variables).toEqual({ base: 'https://api.example.com', city: 'Izmir' });
  });

  it('names the nodes that need their secret again after a copilot answer', async () => {
    const data = { label: 'Call', method: 'GET', url: 'https://api.example.com/a' };
    const auth = { authType: 'bearer', authToken: 'sk-secret' };
    seed([
      {
        id: 'node_2',
        type: 'httpRequestNode',
        position: { x: 0, y: 0 },
        data: { ...data, ...auth },
      },
    ]);
    const ref = await mountEditor();
    const answer = (url: string) => ({
      name: '',
      nodes: [{ id: 'node_2', type: 'httpRequest', ...data, url, auth: { type: 'bearer' } }],
      edges: [],
    });
    toast.error.mockClear();
    await step(() => ref.current!.handleApplyWorkflow(answer('https://api.example.com/b')));
    expect(toast.error).not.toHaveBeenCalled();
    await step(() => ref.current!.handleApplyWorkflow(answer('https://other.example.net/b')));
    expect(toast.error).toHaveBeenCalledWith('Enter the token or password again for: Call');
  });

  it('adds a node of every kind, and only one trigger', async () => {
    seed([manualTrigger]);
    const ref = await mountEditor();
    for (const type of ['triggerNode', 'errorHandlerNode', 'errorHandlerNode', 'switchNode'])
      await step(() => ref.current!.handleAddNode(type));
    expect(ref.current!.nodes.map((n) => `${n.id} ${n.type}`)).toEqual([
      'node_1 triggerNode',
      'node_2 errorHandlerNode',
      'node_3 switchNode',
    ]);
    expect(ref.current!.nodes[2]!.data).toMatchObject({ cases: [{ label: 'case_1', value: '' }] });
  });

  it('hydrates gateway-canonical httpRequestNode auth into panel fields on load', async () => {
    seed([
      {
        id: 'node_1',
        type: 'httpRequestNode',
        position: { x: 0, y: 0 },
        data: {
          label: 'Call',
          method: 'GET',
          url: 'https://api.example.com',
          auth: { type: 'bearer', token: 'sk-canonical' },
        },
      },
    ]);
    const ref = await mountEditor();
    expect(ref.current!.nodes[0]!.data).toMatchObject({
      authType: 'bearer',
      authToken: 'sk-canonical',
    });
  });

  it('undoes nodes added via handleAddNode and addToolNode with Ctrl+Z', async () => {
    seed([toolNode]);
    const ref = await mountEditor();
    await step(() => ref.current!.handleAddNode('llmNode'));
    await step(() => ref.current!.addToolNode('web_fetch'));
    expect(ref.current!.nodes).toHaveLength(3);

    await step(() =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true })
      )
    );
    expect(ref.current!.nodes).toHaveLength(2);

    await step(() =>
      document.dispatchEvent(
        new KeyboardEvent('keydown', { key: 'z', ctrlKey: true, bubbles: true })
      )
    );
    expect(ref.current!.nodes).toHaveLength(1);
  });
});
