/**
 * What a tool call really runs. Agents reach most tools through `use_tool`, and can put a
 * call into a trigger or a workflow that runs later, so the name of the call alone says
 * nothing. Every check of a tool call asks here what it has to judge.
 */

import { desanitizeToolName, getBaseName } from '@ownpilot/core/tools';
import { resolveToolAlias } from '../../tools/registry/aliases.js';

export interface DispatchedCall {
  name: string;
  args?: Record<string, unknown>;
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

/** Calls that a tool stores, to run them later without its caller. */
function storedCalls({ name, args }: DispatchedCall): DispatchedCall[] {
  const base = toolBaseName(name);
  if (base === 'create_trigger' || base === 'cron_from_natural_language') {
    const payload = toolArgs(args?.action_payload);
    if (args?.action_type !== 'tool' || typeof payload?.tool !== 'string') return [];
    const { tool, ...rest } = payload;
    return [{ name: tool as string, args: rest }];
  }
  if (base === 'create_workflow' && Array.isArray(args?.steps)) {
    return args.steps.flatMap((entry: unknown) => {
      const step = toolArgs(entry);
      if (step?.type !== 'tool') return [];
      return [{ name: String(step.tool ?? ''), args: toolArgs(step.arguments) }];
    });
  }
  return [];
}

/** All that has to be allowed for a call: what runs now, and what it stores for later. */
export function governedCalls(name: string, args: Args | undefined): DispatchedCall[] | null {
  const governed: DispatchedCall[] = [];
  for (const call of dispatchedCalls(name, args) ?? [null]) {
    if (!call) return null;
    governed.push(call);
    for (const later of storedCalls(call)) {
      const inner = dispatchedCalls(later.name, later.args);
      if (!inner) return null;
      governed.push(...inner);
    }
  }
  return governed;
}
