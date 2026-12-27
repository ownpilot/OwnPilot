/**
 * What a tool call really runs. Agents reach most tools through `use_tool`, and can put a
 * call into a trigger or a workflow that runs later, so the name of the call alone says
 * nothing. Every check of a tool call asks here what it has to judge.
 */

import { getToolService, getTriggerService, hasToolService } from '@ownpilot/core/services';
import { desanitizeToolName, getBaseName } from '@ownpilot/core/tools';
import { LOCAL_OWNER_ID } from '../../config/defaults.js';
import { resolveToolAlias } from '../../tools/registry/aliases.js';
import { resolveWorkflowToolName } from '../workflow/executors/utils.js';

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

/**
 * A call as it is written in another one. Null when its arguments cannot be read, such as a
 * template in place of all of them, which is filled in only when the workflow runs.
 */
function writtenCall(name: string, raw: unknown, templated?: true): DispatchedCall | null {
  const args = toolArgs(raw);
  if (!args && raw !== undefined && raw !== null && raw !== '') return null;
  return { name, args, ...(templated && { templated }) };
}

/** All of them, or null when one cannot be known. */
const allKnown = (calls: (DispatchedCall | null)[]) =>
  calls.every((call) => call !== null) ? calls : null;

function callsIn(list: unknown): DispatchedCall[] | null {
  if (!Array.isArray(list) || list.length === 0) return null;
  const calls: DispatchedCall[] = [];
  for (const entry of list) {
    const { tool_name: name, arguments: args } = toolArgs(entry) ?? {};
    if (typeof name !== 'string' || !name) return null;
    // The dispatchers do not run each other.
    if (toolSpellings(name).some(isDispatcher)) return null;
    const call = writtenCall(name, args);
    if (!call) return null;
    calls.push(call);
  }
  return calls;
}

/** The calls that run now: the call itself, or those inside `use_tool`. Null when it names none. */
export function dispatchedCalls(name: string, args: Args | undefined): DispatchedCall[] | null {
  if (!isDispatcher(name)) return [{ name, args }];
  return callsIn(toolBaseName(name) === 'use_tool' ? [args] : args?.calls);
}

type Node = { type: string; data: unknown };

/** More than any workflow has, and little enough to look at for one call. */
const MAX_CALLS = 1_000;

/** Tools that store calls for later, or start what is stored. */
const STARTERS = new Set([
  'create_trigger',
  'cron_from_natural_language',
  'enable_trigger',
  'fire_trigger',
  'create_workflow',
  'run_workflow',
]);

/** What a template fills in is only known when the workflow runs. */
const isOpen = (value: unknown) => (JSON.stringify(value) ?? '').includes('{{');

/** What a call looks up by its id, which has to be looked into only once. */
function storedId(base: string, args: Args = {}): string | undefined {
  if (base === 'run_workflow') return `workflow ${args.workflow_id}`;
  if (base === 'fire_trigger') return `trigger ${args.trigger_id}`;
  return base === 'enable_trigger' && args.enabled !== false
    ? `trigger ${args.trigger_id}`
    : undefined;
}

/** The tool that a workflow runs for a name; it also takes names without their dots. */
const runName = (name: string) =>
  hasToolService() ? resolveWorkflowToolName(name, getToolService()) : name;

/** The tool calls that a node of a workflow amounts to. */
function callsOfNode({ type, data }: Node): (DispatchedCall | null)[] {
  const d = toolArgs(data) ?? {};
  switch (type) {
    case 'toolNode':
      return [writtenCall(runName(String(d.toolName ?? '')), d.toolArgs, true)];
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

/** What the action of a trigger runs. */
function callsOfAction(type: unknown, payload: Args = {}): DispatchedCall[] {
  const { tool, workflowId, ...rest } = payload;
  if (type === 'workflow') return [{ name: 'run_workflow', args: { workflow_id: workflowId } }];
  return type === 'tool' && typeof tool === 'string' ? [{ name: tool, args: rest }] : [];
}

/**
 * Calls that a tool stores for later, or that are stored already and now run. Null when the id of
 * what runs is no text: the tool could read it in another way than this check.
 */
async function storedCalls({ name, args }: DispatchedCall): Promise<DispatchedCall[] | null> {
  switch (toolBaseName(name)) {
    case 'create_trigger':
    case 'cron_from_natural_language':
      return callsOfAction(args?.action_type, toolArgs(args?.action_payload));
    case 'enable_trigger':
    case 'fire_trigger': {
      // A trigger that is switched on runs as well, only later.
      if (toolBaseName(name) === 'enable_trigger' && args?.enabled === false) return [];
      if (typeof args?.trigger_id !== 'string') return null;
      const trigger = await getTriggerService().getTrigger(LOCAL_OWNER_ID, args.trigger_id);
      return trigger ? callsOfAction(trigger.action.type, trigger.action.payload) : [];
    }
    case 'create_workflow':
      return allKnown(
        (Array.isArray(args?.steps) ? args.steps : [])
          .map((step: unknown) => toolArgs(step))
          .filter((step) => step?.type === 'tool')
          .map((step) => writtenCall(runName(String(step!.tool ?? '')), step!.arguments, true))
      );
    case 'run_workflow': {
      if (typeof args?.workflow_id !== 'string') return null;
      const { createWorkflowsRepository } =
        await import('../../db/repositories/workflows/index.js');
      const workflow = await createWorkflowsRepository(LOCAL_OWNER_ID).get(args.workflow_id);
      return allKnown((workflow?.nodes ?? []).flatMap(callsOfNode));
    }
    default:
      return [];
  }
}

/**
 * All that has to be allowed for a call: what runs now, what it stores for later, and what is in
 * a workflow or trigger that it runs. Null when a part of it cannot be known.
 */
export async function governedCalls(
  name: string,
  args: Args | undefined
): Promise<DispatchedCall[] | null> {
  const governed: DispatchedCall[] = [];
  // Each workflow and trigger is looked into once, so one that runs itself comes to an end.
  const seen = new Set<string>();
  const open: DispatchedCall[] = [{ name, args }];
  for (let call = open.shift(); call; call = open.shift()) {
    const inner = dispatchedCalls(call.name, call.args);
    if (!inner || governed.length + inner.length > MAX_CALLS) return null;
    for (const run of inner) {
      const base = toolBaseName(run.name);
      const { templated } = call;
      if (templated && (isOpen(run.name) || (STARTERS.has(base) && isOpen(run.args)))) return null;
      governed.push({ ...run, ...(templated && { templated }) });

      const stored = await storedCalls(run);
      if (!stored) return null;
      const id = storedId(base, run.args);
      if (id && seen.has(id)) continue;
      if (id) seen.add(id);
      open.push(...stored.map((later) => ({ ...later, ...(templated && { templated }) })));
    }
  }
  return governed;
}
