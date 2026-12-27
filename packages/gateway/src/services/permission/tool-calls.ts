/**
 * What a tool call really runs. Agents reach most tools through `use_tool`, and can put a
 * call into a trigger or a workflow that runs later, so the name of the call alone says
 * nothing. Every check of a tool call asks here what it has to judge.
 */

import { desanitizeToolName, getBaseName } from '@ownpilot/core/tools';
import { LOCAL_OWNER_ID } from '../../config/defaults.js';
import { resolveToolAlias } from '../../tools/registry/aliases.js';

export interface DispatchedCall {
  name: string;
  args?: Record<string, unknown>;
  /** From a workflow, which fills `{{templates}}` in the arguments when it runs. */
  templated?: boolean;
}

type Args = Record<string, unknown>;

/** Name of a tool without its namespace, also of the form that providers get (`core__x`). */
export function toolBaseName(name: string): string {
  return getBaseName(desanitizeToolName(name));
}

const isDispatcher = (name: string) => /^(batch_)?use_tool$/.test(toolBaseName(name));

/** The name, and the one that runs in its place when no tool has it. */
export function toolSpellings(name: string): string[] {
  const alias = resolveToolAlias(name);
  return alias && alias !== name ? [name, alias] : [name];
}

/** An object, or the JSON text of one, which some models send. */
export function toolArgs(raw: unknown): Args | undefined {
  let value = raw;
  if (typeof raw === 'string') {
    try {
      value = JSON.parse(raw);
    } catch {
      return undefined;
    }
  }
  return value && typeof value === 'object' && !Array.isArray(value) ? (value as Args) : undefined;
}

function callsIn(list: unknown): DispatchedCall[] | null {
  if (!Array.isArray(list) || list.length === 0) return null;
  const calls: DispatchedCall[] = [];
  for (const entry of list) {
    const { tool_name: name, arguments: args } = toolArgs(entry) ?? {};
    if (typeof name !== 'string' || !name) return null;
    // The dispatchers do not run each other.
    if (toolSpellings(name).some(isDispatcher)) return null;
    calls.push({ name, args: toolArgs(args) });
  }
  return calls;
}

/** The calls that run now: the call itself, or those inside `use_tool`. Null when it names none. */
export function dispatchedCalls(name: string, args: Args | undefined): DispatchedCall[] | null {
  if (!isDispatcher(name)) return [{ name, args }];
  return callsIn(toolBaseName(name) === 'use_tool' ? [args] : args?.calls);
}

/** Calls inside calls, such as a workflow that runs a workflow. Deeper ones are refused. */
const MAX_DEPTH = 5;

type Node = { type: string; data: unknown };

/** The tool calls that a node of a workflow amounts to. */
function callsOfNode({ type, data }: Node): DispatchedCall[] {
  const d = toolArgs(data) ?? {};
  switch (type) {
    case 'toolNode':
      return [{ name: String(d.toolName ?? ''), args: toolArgs(d.toolArgs), templated: true }];
    case 'codeNode':
      return [{ name: `execute_${d.language}`, args: { code: d.code }, templated: true }];
    case 'httpRequestNode':
      return [{ name: 'http_request', args: { method: d.method, url: d.url }, templated: true }];
    case 'clawNode':
      return [{ name: 'start_claw', args: d }];
    case 'subWorkflowNode':
      return [{ name: 'run_workflow', args: { workflow_id: d.subWorkflowId } }];
    default:
      return [];
  }
}

/** Calls that a tool stores for later, or that are stored already and now run. */
async function storedCalls({ name, args }: DispatchedCall): Promise<DispatchedCall[]> {
  switch (toolBaseName(name)) {
    case 'create_trigger':
    case 'cron_from_natural_language': {
      const { tool, workflowId, ...rest } = toolArgs(args?.action_payload) ?? {};
      if (args?.action_type === 'workflow') {
        return [{ name: 'run_workflow', args: { workflow_id: workflowId } }];
      }
      return args?.action_type === 'tool' && typeof tool === 'string'
        ? [{ name: tool, args: rest }]
        : [];
    }
    case 'create_workflow':
      return (Array.isArray(args?.steps) ? args.steps : [])
        .map((step: unknown) => toolArgs(step))
        .filter((step) => step?.type === 'tool')
        .map((step) => ({
          name: String(step!.tool ?? ''),
          args: toolArgs(step!.arguments),
          templated: true,
        }));
    case 'run_workflow': {
      if (typeof args?.workflow_id !== 'string') return [];
      const { createWorkflowsRepository } =
        await import('../../db/repositories/workflows/index.js');
      const workflow = await createWorkflowsRepository(LOCAL_OWNER_ID).get(args.workflow_id);
      return (workflow?.nodes ?? []).flatMap(callsOfNode);
    }
    default:
      return [];
  }
}

/**
 * All that has to be allowed for a call: what runs now, what it stores for later, and what is in
 * a workflow that it runs. Null when a part of it names no tool or is too deep to follow.
 */
export async function governedCalls(
  name: string,
  args: Args | undefined
): Promise<DispatchedCall[] | null> {
  const governed: DispatchedCall[] = [];
  let level: DispatchedCall[] = [{ name, args }];
  for (let depth = 0; level.length > 0; depth++) {
    if (depth > MAX_DEPTH) return null;
    const next: DispatchedCall[] = [];
    for (const call of level) {
      const inner = dispatchedCalls(call.name, call.args);
      if (!inner) return null;
      for (const run of inner) {
        const known = { ...run, ...(call.templated && { templated: true }) };
        governed.push(known);
        next.push(...(await storedCalls(known)));
      }
    }
    level = next;
  }
  return governed;
}
