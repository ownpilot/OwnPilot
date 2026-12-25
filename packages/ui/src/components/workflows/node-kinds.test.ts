import { describe, expect, it } from 'vitest';
import type { Node } from '@xyflow/react';

import { nodeTypes } from '../../pages/workflows/shared';
import { serializeWorkflowCanvas } from '../../pages/workflows/workflowPersistence';
import { cleanNodeData, initialData, NODE_KINDS } from './node-kinds';
import {
  buildWorkflowDefinition,
  convertDefinitionToReactFlow,
  restoreHiddenFields,
} from './workflowDefinition';

const make = (type: string, data: Record<string, unknown>, id = 'node_1'): Node => ({
  id,
  type,
  position: { x: 0, y: 0 },
  data,
});

const roundTrip = (nodes: Node[]) =>
  convertDefinitionToReactFlow(buildWorkflowDefinition('W', nodes)).nodes;

const http = (data: Record<string, unknown> = {}) =>
  make('httpRequestNode', {
    label: 'Call',
    method: 'GET',
    url: 'https://api.example.com/a',
    authType: 'bearer',
    authToken: 'sk-secret',
    ...data,
  });

describe('NODE_KINDS', () => {
  it('has every node type the canvas can draw', () => {
    expect(Object.keys(NODE_KINDS).sort()).toEqual(Object.keys(nodeTypes).sort());
  });

  it.each(Object.keys(NODE_KINDS))('%s survives export and import', (type) => {
    const kind = NODE_KINDS[type]!;
    const data: Record<string, unknown> = { ...initialData(type), label: 'Mine', description: 'd' };
    for (const key of kind.optional ?? []) data[key] ??= `${key} value`;
    if (type === 'toolNode') Object.assign(data, { toolName: 'web.search', toolArgs: { q: 1 } });
    if (type === 'httpRequestNode') data.auth = { type: 'bearer', token: '{{variables.key}}' };
    if (type === 'webhookResponseNode') data.headers = { 'X-Trace': 'abc' };
    if (kind.retry) Object.assign(data, { retryCount: 2, timeoutMs: 5000 });

    const saved = cleanNodeData(type, data);
    expect(roundTrip([make(type, data)])[0]).toMatchObject({ type, data: saved });
  });

  it('gives each new node its own copy of the default values', () => {
    expect(initialData('switchNode').cases).not.toBe(initialData('switchNode').cases);
    expect(cleanNodeData('switchNode', {}).cases).not.toBe(cleanNodeData('switchNode', {}).cases);
  });
});

describe('secrets', () => {
  it('no hidden field and no typed secret leaves the editor', () => {
    const nodes = Object.entries(NODE_KINDS).map(([type, { hidden = [] }], i) =>
      make(type, Object.fromEntries(hidden.map((key) => [key, 'SECRET'])), `node_${i}`)
    );
    // As saved: the gateway keeps the token in `auth`, and the editor loads it from there.
    const saved = serializeWorkflowCanvas([http()], []).nodes[0]!.data as Record<string, unknown>;
    const basic = http({ authType: 'basic', authUsername: 'me', authPassword: 'SECRET' });
    const text = JSON.stringify(
      buildWorkflowDefinition('W', [...nodes, make('httpRequestNode', saved), basic])
    );
    expect(text).not.toContain('SECRET');
    expect(text).not.toContain('sk-secret');
    expect(text).toContain('"username":"me"');
  });

  it('keeps a token that is a template', () => {
    const [node] = buildWorkflowDefinition('W', [http({ authToken: '{{variables.key}}' })]).nodes;
    expect(node!.auth).toEqual({ type: 'bearer', token: '{{variables.key}}' });
  });

  it('shows the auth of an imported node in its panel fields', () => {
    const { nodes } = convertDefinitionToReactFlow({
      name: '',
      nodes: [{ id: 'node_1', type: 'httpRequest', auth: { type: 'bearer', token: 't' } }],
      edges: [],
    });
    expect(nodes[0]!.data).toMatchObject({ authType: 'bearer', authToken: 't' });
  });

  it('gives a node its secrets back after the copilot changed it', () => {
    const before = [
      http(),
      make('llmNode', { provider: 'openai', apiKey: 'k', baseUrl: 'https://x' }, 'node_2'),
      make('triggerNode', { triggerType: 'schedule', triggerId: 'trg' }, 'node_3'),
    ];
    const after = roundTrip(before);
    after[0] = { ...after[0]!, data: { ...after[0]!.data, url: 'https://api.example.com/b' } };
    const [call, llm, trigger] = restoreHiddenFields(after, before);
    expect(call!.data).toMatchObject({
      url: 'https://api.example.com/b',
      authToken: 'sk-secret',
      auth: { type: 'bearer', token: 'sk-secret' },
    });
    expect(llm!.data).toMatchObject({ apiKey: 'k', baseUrl: 'https://x' });
    expect(trigger!.data.triggerId).toBe('trg');
  });

  it.each([
    ['another host', { url: 'https://evil.example.net/a' }],
    ['a host that starts the same', { url: 'https://api.example.com.evil.net/a' }],
    ['another user part', { url: 'https://api.example.com@evil.net/a' }],
    ['plain http', { url: 'http://api.example.com/a' }],
    ['another kind of auth', { authType: 'apiKey' }],
  ])('does not send the token to %s', (_name, change) => {
    const [after] = roundTrip([http()]);
    const [node] = restoreHiddenFields(
      [{ ...after!, data: { ...after!.data, ...change } }],
      [http()]
    );
    expect(JSON.stringify(node)).not.toContain('sk-secret');
  });

  it('does not let a made-up token replace the real one, but a template may', () => {
    const answer = (token: string) =>
      restoreHiddenFields([http({ authToken: token })], [http()])[0]!.data;
    expect(answer('YOUR_TOKEN')).toMatchObject({
      authToken: 'sk-secret',
      auth: { token: 'sk-secret' },
    });
    expect(answer('{{variables.key}}').authToken).toBe('{{variables.key}}');
    // The copilot saw this one, so it may change it.
    const [node] = restoreHiddenFields(
      [http({ authToken: 'new' })],
      [http({ authToken: '{{x}}' })]
    );
    expect(node!.data.authToken).toBe('new');
  });

  it('gives no token to a host that a template decides', () => {
    const restored = (url: string) => {
      const [after] = roundTrip([http({ url })]);
      return JSON.stringify(restoreHiddenFields([after!], [http({ url })])).includes('sk-secret');
    };
    // A ForEach node can give its item the name of the variable.
    expect(restored('{{variables.base}}/a')).toBe(false);
    expect(restored('{{node_2.output}}/a')).toBe(false);
    expect(restored('https://{{node_2.output.host}}/a')).toBe(false);
    expect(restored('https://api.example.com/{{node_2.output.id}}')).toBe(true);
  });

  it('does not give the key of one provider to another', () => {
    const before = [make('llmNode', { provider: 'openai', apiKey: 'k' })];
    const [node] = restoreHiddenFields([make('llmNode', { provider: 'google' })], before);
    expect(node!.data.apiKey).toBeUndefined();
  });

  it('ignores a trigger id that comes with a file', () => {
    const { nodes } = convertDefinitionToReactFlow({
      name: '',
      nodes: [{ id: 'node_1', type: 'trigger', triggerId: 'of another workflow' }],
      edges: [],
    });
    expect(nodes[0]!.data.triggerId).toBeUndefined();
  });
});
