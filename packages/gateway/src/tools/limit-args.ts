/**
 * Size-argument bounds for list-returning AI tools, applied in the executor.
 *
 * The use_tool proxy's `applyToolLimits` only caps values above a tool's max
 * (and defaults missing/NaN ones): 0, negative and fractional values pass
 * through, and the direct executeTool path (triggers, workflows, plans) skips
 * it entirely. The repos drop LIMIT for a falsy limit (0 = whole table) and
 * Postgres rejects negative / fractional LIMIT and OFFSET, so executors
 * normalize here using the same TOOL_MAX_LIMITS entries.
 */

import { TOOL_MAX_LIMITS } from '@ownpilot/core/tools';

function toNumber(value: unknown): number {
  if (typeof value === 'number') return value;
  if (typeof value === 'string' && value.trim() !== '') return Number(value);
  return NaN;
}

/** Integer limit in 1..max for `toolName` (its TOOL_MAX_LIMITS entry); the default when missing/invalid. */
export function toolListLimit(toolName: string, value: unknown): number {
  const { maxValue, defaultValue } = TOOL_MAX_LIMITS[toolName] ?? {
    maxValue: 50,
    defaultValue: 20,
  };
  const n = toNumber(value);
  if (Number.isNaN(n)) return defaultValue;
  return Math.min(maxValue, Math.max(1, Math.trunc(n)));
}

/** Non-negative integer offset; 0 when missing/invalid. */
export function toolListOffset(value: unknown): number {
  const n = toNumber(value);
  return Number.isFinite(n) && n > 0 ? Math.trunc(n) : 0;
}
