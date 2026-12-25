// @vitest-environment happy-dom

/**
 * Tests for NodeConfigPanel — the router that selects the right config
 * panel component for each node type. The frame is tested in NodePanel.test.tsx.
 */

import { afterEach, describe, expect, it, vi } from 'vitest';
import { createElement } from 'react';
import { createRoot } from 'react-dom/client';
import { act } from 'react';
import { NodeConfigPanel } from './NodeConfigPanel';

function makeNode(type: string, data: Record<string, unknown> = {}) {
  return {
    id: 'n1',
    type,
    position: { x: 0, y: 0 },
    data,
  };
}

function renderPanel(panelType: string, data: Record<string, unknown> = {}) {
  const onUpdate = vi.fn();
  const onDelete = vi.fn();
  const onClose = vi.fn();
  const container = document.createElement('div');
  document.body.appendChild(container);
  const root = createRoot(container);
  act(() => {
    root.render(
      createElement(NodeConfigPanel, {
        node: makeNode(panelType, data),
        upstreamNodes: [],
        onUpdate,
        onDelete,
        onClose,
      })
    );
  });
  return {
    container,
    onUpdate,
    onDelete,
    onClose,
    cleanup: () => {
      act(() => root.unmount());
      container.remove();
    },
    text: () => container.textContent ?? '',
  };
}

afterEach(() => {
  document.body.replaceChildren();
});

// ── Routing ──

describe('NodeConfigPanel routing', () => {
  it('renders triggerNode with TriggerConfigPanel', () => {
    const r = renderPanel('triggerNode', { triggerType: 'manual', label: 'Start' });
    expect(r.text()).toContain('Start');
    r.cleanup();
  });

  it('renders llmNode with LlmConfigPanel', () => {
    const r = renderPanel('llmNode', { provider: 'openai', model: 'gpt-4', label: 'LLM' });
    expect(r.text()).toContain('LLM');
    r.cleanup();
  });

  it('renders conditionNode with ConditionConfigPanel', () => {
    const r = renderPanel('conditionNode', { expression: 'x > 0', label: 'Check' });
    expect(r.text()).toContain('Check');
    r.cleanup();
  });

  it('renders codeNode with CodeConfigPanel', () => {
    const r = renderPanel('codeNode', { language: 'javascript', code: 'x', label: 'Run' });
    expect(r.text()).toContain('Run');
    r.cleanup();
  });

  it('renders transformerNode with TransformerConfigPanel', () => {
    const r = renderPanel('transformerNode', { expression: 'x * 2', label: 'XForm' });
    expect(r.text()).toContain('XForm');
    r.cleanup();
  });

  it('renders forEachNode with ForEachConfigPanel', () => {
    const r = renderPanel('forEachNode', { arrayExpression: 'items', label: 'Loop' });
    expect(r.text()).toContain('Loop');
    r.cleanup();
  });

  it('renders httpRequestNode with HttpRequestConfigPanel', () => {
    const r = renderPanel('httpRequestNode', { method: 'GET', url: '/x', label: 'Fetch' });
    expect(r.text()).toContain('Fetch');
    r.cleanup();
  });

  it('renders delayNode with DelayConfigPanel', () => {
    const r = renderPanel('delayNode', { duration: '30', unit: 'seconds', label: 'Pause' });
    expect(r.text()).toContain('Pause');
    r.cleanup();
  });

  it('renders switchNode with SwitchConfigPanel', () => {
    const r = renderPanel('switchNode', { expression: 'x', label: 'Route' });
    expect(r.text()).toContain('Route');
    r.cleanup();
  });

  it('renders errorHandlerNode with ErrorHandlerConfigPanel', () => {
    const r = renderPanel('errorHandlerNode', { label: 'Catch' });
    expect(r.text()).toContain('Catch');
    r.cleanup();
  });

  it('renders subWorkflowNode with SubWorkflowConfigPanel', () => {
    const r = renderPanel('subWorkflowNode', { subWorkflowName: 'Child', label: 'Sub' });
    expect(r.text()).toContain('Sub');
    r.cleanup();
  });

  it('renders approvalNode with ApprovalConfigPanel', () => {
    const r = renderPanel('approvalNode', { label: 'Gate' });
    expect(r.text()).toContain('Gate');
    r.cleanup();
  });

  it('renders stickyNoteNode with StickyNoteConfigPanel', () => {
    const r = renderPanel('stickyNoteNode', { text: 'note body', label: 'Note' });
    expect(r.text()).toContain('Note');
    r.cleanup();
  });

  it('renders notificationNode with NotificationConfigPanel', () => {
    const r = renderPanel('notificationNode', { severity: 'info', label: 'Alert' });
    expect(r.text()).toContain('Notification');
    expect(r.text()).toContain('Message');
    r.cleanup();
  });

  it('renders parallelNode with ParallelConfigPanel', () => {
    const r = renderPanel('parallelNode', { branchCount: 3, label: 'Fan' });
    expect(r.text()).toContain('Parallel');
    expect(r.text()).toContain('Branch Count');
    r.cleanup();
  });

  it('renders mergeNode with MergeConfigPanel', () => {
    const r = renderPanel('mergeNode', { label: 'Join' });
    expect(r.text()).toContain('Merge');
    expect(r.text()).toContain('Merge Mode');
    r.cleanup();
  });

  it('renders dataStoreNode with DataStoreConfigPanel', () => {
    const r = renderPanel('dataStoreNode', { operation: 'get', key: 'k', label: 'Store' });
    expect(r.text()).toContain('Store');
    r.cleanup();
  });

  it('renders schemaValidatorNode with SchemaValidatorConfigPanel', () => {
    const r = renderPanel('schemaValidatorNode', { label: 'Validate' });
    expect(r.text()).toContain('Schema Validator');
    expect(r.text()).toContain('Strict Mode');
    r.cleanup();
  });

  it('renders filterNode with FilterConfigPanel', () => {
    const r = renderPanel('filterNode', { condition: 'x > 0', label: 'Filter' });
    expect(r.text()).toContain('Filter');
    r.cleanup();
  });

  it('renders mapNode with MapConfigPanel', () => {
    const r = renderPanel('mapNode', { expression: 'x', label: 'Map' });
    expect(r.text()).toContain('Map');
    r.cleanup();
  });

  it('renders aggregateNode with AggregateConfigPanel', () => {
    const r = renderPanel('aggregateNode', { operation: 'count', label: 'Count' });
    expect(r.text()).toContain('Count');
    r.cleanup();
  });

  it('renders webhookResponseNode with WebhookResponseConfigPanel', () => {
    const r = renderPanel('webhookResponseNode', { statusCode: 200, label: 'Reply' });
    expect(r.text()).toContain('Webhook Response');
    expect(r.text()).toContain('Status Code');
    r.cleanup();
  });

  it('renders clawNode with ClawConfigPanel', () => {
    const r = renderPanel('clawNode', { name: 'Agent', label: 'Claw' });
    expect(r.text()).toContain('Claw');
    r.cleanup();
  });

  it('falls back to ToolConfigPanel for the default (toolNode) case', () => {
    const r = renderPanel('toolNode', { toolName: 'core.search', label: 'Search' });
    expect(r.text()).toContain('Search');
    r.cleanup();
  });

  it.each([
    ['approvalNode', { approvalMessage: 'first' }, { approvalMessage: 'second' }],
    ['clawNode', { mission: 'first' }, { mission: 'second' }],
    ['subWorkflowNode', { description: 'first' }, { description: 'second' }],
  ])('shows the newly selected node after another %s', (type, first, second) => {
    const container = document.createElement('div');
    const root = createRoot(container);
    const show = (id: string, data: Record<string, unknown>) =>
      act(() =>
        root.render(
          createElement(NodeConfigPanel, {
            node: { ...makeNode(type, data), id },
            upstreamNodes: [],
            onUpdate: vi.fn(),
            onDelete: vi.fn(),
            onClose: vi.fn(),
          })
        )
      );
    show('n1', first);
    show('n2', second);
    const values = [...container.querySelectorAll('input, textarea')].map(
      (field) => (field as HTMLInputElement).value
    );
    expect(values).toContain('second');
    expect(values).not.toContain('first');
    act(() => root.unmount());
  });

  it('calls onClose when the close button is clicked', () => {
    const r = renderPanel('llmNode', { label: 'LLM' });
    act(() => r.container.querySelector<HTMLElement>('[aria-label="Close"]')!.click());
    expect(r.onClose).toHaveBeenCalledOnce();
    r.cleanup();
  });
});
