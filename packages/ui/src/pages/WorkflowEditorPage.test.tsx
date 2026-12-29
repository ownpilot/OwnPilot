// @vitest-environment happy-dom

/**
 * WorkflowEditorPage (page shell) smoke + regression tests.
 *
 * The editor state lives in useWorkflowEditor (tested in pages/workflows/);
 * this file covers what the shell itself does: loading/empty states, which
 * side panel it mounts.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { cleanup, hasText, render, LAZY } from '../test-harness';
import { act } from 'react';
import { WorkflowEditorPage } from './WorkflowEditorPage';

// ─── Mocks ────────────────────────────────────────────────────────────────

type RestoreFn = (d: {
  nodes: unknown[];
  edges: unknown[];
  variables: Record<string, unknown>;
}) => void;

const mobile = vi.hoisted(() => ({ on: false }));
const captured = vi.hoisted(() => ({ restore: null as RestoreFn | null }));

const editor = vi.hoisted(() => ({
  isLoading: false,
  workflow: { id: 'wf-1' } as { id: string } | null,
  id: 'wf-1',
  nodes: [] as Array<{ id: string }>,
  edges: [] as Array<Record<string, unknown>>,
  nodeIdCounter: { current: 3 },
  selectedNode: null,
  showVariables: false,
  showInputParams: false,
  showVersions: true,
  showCopilot: false,
  showNodeSearch: false,
  showTemplates: false,
  showSource: false,
  setNodes: (n: Array<{ id: string }>) => {
    editor.nodes = n;
  },
  setEdges: (e: Array<Record<string, unknown>>) => {
    editor.edges = e;
  },
  setVariables: () => {},
  setHasUnsavedChanges: () => {},
  setShowVersions: () => {},
  setShowTemplates: vi.fn(),
  applyDefinition: vi.fn(),
  handleRestoreVersion: vi.fn(),
  toast: { success: () => {}, error: () => {} },
}));

vi.mock('./workflows/useWorkflowEditor', () => ({ useWorkflowEditor: () => editor }));
vi.mock('../hooks/useMediaQuery', () => ({ useIsMobile: () => mobile.on }));
vi.mock('../components/workflows/WorkflowVersionsPanel', () => ({
  WorkflowVersionsPanel: (p: { onRestore: RestoreFn }) => {
    captured.restore = p.onRestore;
    return <div>versions-panel</div>;
  },
}));
vi.mock('../components/workflows/TemplateGallery', () => ({
  TemplateGallery: (p: { onUseTemplate: (t: unknown) => void }) => (
    <button onClick={() => p.onUseTemplate({ name: 'T', definition: { nodes: [], edges: [] } })}>
      use-template
    </button>
  ),
}));
vi.mock('../components/workflows/ToolPalette', () => ({
  ToolPalette: () => <div>workflow-tool-list</div>,
}));
vi.mock('../components/workflows/NodeConfigPanel', () => ({ NodeConfigPanel: () => null }));
vi.mock('../components/workflows/NodeSearchPalette', () => ({ NodeSearchPalette: () => null }));
vi.mock('../components/workflows/VariablesPanel', () => ({ VariablesPanel: () => null }));
vi.mock('../components/workflows/InputParametersPanel', () => ({
  InputParametersPanel: () => null,
}));
vi.mock('./workflows/WorkflowEditorToolbar', () => ({ WorkflowEditorToolbar: () => null }));
vi.mock('./workflows/WorkflowCanvas', () => ({ WorkflowCanvas: () => <div>canvas</div> }));
vi.mock('./workflows/MobileWorkflowView', () => ({
  MobileWorkflowView: (p: { editor: { handleRestoreVersion: RestoreFn } }) => {
    captured.restore = p.editor.handleRestoreVersion;
    return <div>mobile-view</div>;
  },
}));

beforeEach(() => {
  localStorage.clear();
  editor.isLoading = false;
  editor.workflow = { id: 'wf-1' };
  editor.nodes = [];
  editor.edges = [];
  editor.nodeIdCounter.current = 3;
  captured.restore = null;
  mobile.on = false;
  editor.showTemplates = false;
  editor.setShowTemplates.mockClear();
});

afterEach(cleanup);

// ─── Tests ────────────────────────────────────────────────────────────────

describe('WorkflowEditorPage', () => {
  it('lets the tool list collapse without unmounting the canvas', () => {
    const c = render(<WorkflowEditorPage />);
    expect(hasText(c, 'workflow-tool-list')).toBe(true);
    const collapse = c.querySelector<HTMLButtonElement>('[aria-label="Collapse workflow tools"]');
    expect(collapse).not.toBeNull();
    act(() => collapse!.click());
    expect(c.querySelector('#workflow-tools')?.hasAttribute('hidden')).toBe(true);
    expect(hasText(c, 'canvas')).toBe(true);
    act(() => c.querySelector<HTMLButtonElement>('[aria-label="Expand workflow tools"]')!.click());
    expect(c.querySelector('#workflow-tools')?.hasAttribute('hidden')).toBe(false);
  });

  it('shows the loading state', () => {
    editor.isLoading = true;
    const c = render(<WorkflowEditorPage />);
    expect(hasText(c, 'Loading workflow...')).toBe(true);
  });

  it('renders nothing when the workflow is missing', () => {
    editor.workflow = null;
    const c = render(<WorkflowEditorPage />);
    expect(c.textContent).toBe('');
  });

  it('mounts the canvas and the versions panel', () => {
    const c = render(<WorkflowEditorPage />);
    expect(hasText(c, 'canvas')).toBe(true);
    expect(hasText(c, 'versions-panel')).toBe(true);
  });

  it.each([true, false])('gives the versions panel the restore of the editor (mobile: %s)', (m) => {
    mobile.on = m;
    const c = render(<WorkflowEditorPage />);
    expect(hasText(c, m ? 'mobile-view' : 'versions-panel')).toBe(true);
    expect(captured.restore).toBe(editor.handleRestoreVersion);
  });

  it.each([true, false])('closes the templates only when one was applied (%s)', async (applied) => {
    editor.showTemplates = true;
    editor.applyDefinition.mockResolvedValue(applied);
    const c = render(<WorkflowEditorPage />);
    await vi.waitFor(() => expect(hasText(c, 'use-template')).toBe(true), LAZY);
    const button = [...c.querySelectorAll('button')].find((b) => b.textContent === 'use-template')!;
    await act(async () => button.click());
    expect(editor.applyDefinition).toHaveBeenCalledWith(
      { nodes: [], edges: [] },
      'Template "T" applied'
    );
    expect(editor.setShowTemplates).toHaveBeenCalledTimes(applied ? 1 : 0);
  });
});
