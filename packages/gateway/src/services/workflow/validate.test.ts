import { describe, expect, it } from 'vitest';
import { WORKFLOW_NODE_TYPES } from './node-types.js';
import { validateWorkflow } from './validate.js';

type Data = Record<string, unknown>;
const node = (type: string, data: Data = {}, id = 'n') => ({ id, type, data });
const errorsOf = (type: string, data: Data = {}) => validateWorkflow([node(type, data)], []);

describe('nodes', () => {
  it.each<[string, Data, string[]]>([
    ['llmNode', {}, ['LLM node requires "userMessage"']],
    ['conditionNode', {}, ['Condition node requires "expression"']],
    ['codeNode', {}, ['Code node requires "language"', 'Code node requires "code"']],
    ['transformerNode', {}, ['Transformer node requires "expression"']],
    ['forEachNode', {}, ['ForEach node requires "arrayExpression"']],
    ['httpRequestNode', { method: 'GET' }, ['HTTP Request node requires "url"']],
    ['delayNode', {}, ['Delay node requires "duration"', 'Delay node requires "unit"']],
    ['toolNode', {}, ['Tool node requires "toolName"']],
    ['subWorkflowNode', {}, ['Sub-workflow node requires a target workflow']],
    ['notificationNode', {}, ['Notification node requires "message"']],
    ['parallelNode', { branchCount: 1 }, ['Parallel node requires "branchCount" >= 2']],
    ['parallelNode', { branchCount: '3' }, ['Parallel node requires "branchCount" >= 2']],
    ['dataStoreNode', { key: 'k' }, ['DataStore node requires "operation"']],
    ['dataStoreNode', { operation: 'get' }, ['DataStore node requires "key"']],
    ['dataStoreNode', { operation: 'drop', key: 'k' }, ['DataStore node has invalid "operation"']],
    ['schemaValidatorNode', { schema: 'x' }, ['SchemaValidator node requires "schema" (object)']],
    ['filterNode', { condition: 'x' }, ['Filter node requires "arrayExpression"']],
    ['mapNode', { arrayExpression: 'x' }, ['Map node requires "expression"']],
    ['aggregateNode', { arrayExpression: 'x' }, ['Aggregate node requires "operation"']],
    [
      'aggregateNode',
      { arrayExpression: 'x', operation: 'median' },
      ['Aggregate node has invalid "operation"'],
    ],
    ['clawNode', {}, ['Claw node requires "name"', 'Claw node requires "mission"']],
    [
      'clawNode',
      { name: 'a', mission: 'b', mode: 'forever', sandbox: 'none' },
      ['Claw node has invalid "mode"', 'Claw node has invalid "sandbox"'],
    ],
    [
      'switchNode',
      {},
      ['Switch node requires "expression"', 'Switch node requires at least one case'],
    ],
    [
      'switchNode',
      {
        expression: 'x',
        cases: [
          { label: 'a' },
          { label: ' a ' },
          {},
          null,
          { label: 'Default' },
          { label: 'b'.repeat(101) },
        ],
      },
      [
        'Switch case label "a" is duplicated',
        'Switch case 3 requires "label"',
        'Switch case 4 requires "label"',
        'Switch case label "default" is reserved',
        `Switch case "${'b'.repeat(101)}" label is too long`,
      ],
    ],
    ['nonsenseNode', {}, ['Unknown node type "nonsenseNode"']],
    [
      'mergeNode',
      { retryCount: 6, timeoutMs: -1 },
      ['retryCount must be between 0 and 5', 'timeoutMs must be between 0 and 300000'],
    ],
    [
      'mergeNode',
      { retryCount: -1, timeoutMs: 300_001 },
      ['retryCount must be between 0 and 5', 'timeoutMs must be between 0 and 300000'],
    ],
  ])('%s %j', (type, data, expected) => {
    expect(errorsOf(type, data)).toEqual(expected.map((error) => `Node "n": ${error}`));
  });

  it.each<[string, Data]>([
    ['llmNode', { userMessage: 'hi' }], // the user has a default provider and model
    ['dataStoreNode', { operation: 'list' }],
    ['clawNode', { name: 'a', mission: 'b', mode: 'interval', timeoutMs: 86_400_000 }],
    ['mergeNode', { retryCount: 5, timeoutMs: 300_000 }],
    ['switchNode', { expression: 'x', cases: [{ label: 'a' }] }],
  ])('%s %j is fine', (type, data) => expect(errorsOf(type, data)).toEqual([]));

  it('knows every type', () => {
    for (const type of WORKFLOW_NODE_TYPES) {
      expect(errorsOf(type).join()).not.toContain('Unknown');
    }
  });

  it('are at most 500, with one trigger and one error handler', () => {
    const many = Array.from({ length: 501 }, (_, i) => node('stickyNoteNode', {}, `n${i}`));
    expect(validateWorkflow(many, [])).toEqual(['Workflow exceeds maximum node count (501/500)']);
    expect(validateWorkflow(many.slice(1), [])).toEqual([]);
    const twice = ['triggerNode', 'errorHandlerNode'].flatMap((type) => [
      node(type, {}, `${type}1`),
      node(type, {}, `${type}2`),
    ]);
    expect(validateWorkflow(twice, [])).toEqual([
      'Only one trigger node allowed (found 2)',
      'Only one error handler node allowed (found 2)',
    ]);
  });
});

describe('edges', () => {
  const branches: [string, Data, string[], string][] = [
    ['conditionNode', { expression: 'x' }, ['true', 'false'], '"true" or "false"'],
    ['forEachNode', { arrayExpression: 'x' }, ['each', 'done'], '"each" or "done"'],
    [
      'switchNode',
      { expression: 'x', cases: [{ label: 'a' }] },
      ['a', 'default'],
      'a case label or "default"',
    ],
    ['parallelNode', { branchCount: 2 }, ['branch-0', 'branch-1'], '"branch-0" to "branch-1"'],
  ];
  const connect = (type: string, data: Data, sourceHandle?: string) =>
    validateWorkflow(
      [node(type, data, 'a'), node('mergeNode', {}, 'b')],
      [{ source: 'a', target: 'b', sourceHandle }]
    );

  it.each(branches)('from %s take one of its exits', (type, data, exits, hint) => {
    for (const exit of exits) expect(connect(type, data, exit)).toEqual([]);
    expect(connect(type, data)).toEqual([`Edge from "a" (${type}) requires a sourceHandle`]);
    const [error] = connect(type, data, 'other');
    expect(error).toContain(`has invalid sourceHandle "other" (must be ${hint})`);
  });

  it('lead from a node to a node', () => {
    expect(validateWorkflow([], [{ source: 'x', target: 'y' }])).toEqual([
      'Edge source "x" references non-existent node',
      'Edge target "y" references non-existent node',
    ]);
  });

  it('make no cycle', () => {
    const errors = validateWorkflow(
      [node('mergeNode', {}, 'a'), node('mergeNode', {}, 'b')],
      [
        { source: 'a', target: 'b' },
        { source: 'b', target: 'a' },
      ]
    );
    expect(errors).toEqual([expect.stringContaining('contains a cycle')]);
  });
});

it('output aliases are identifiers, used once and not reserved', () => {
  const withAlias = (...aliases: string[]) =>
    validateWorkflow(
      aliases.map((outputAlias, i) => node('mergeNode', { outputAlias }, `n${i}`)),
      []
    );
  expect(withAlias('one', '_two', ' ')).toEqual([]);
  expect(withAlias('trigger', '1st', 'same', ' same ')).toEqual([
    'Node "n0": Output alias "trigger" is a reserved word',
    'Node "n1": Output alias "1st" must be a valid identifier (letters, digits, underscores)',
    'Duplicate output alias "same" on nodes "n2" and "n3"',
  ]);
});
