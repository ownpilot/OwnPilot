/**
 * One place that sees every model call: it is asked before the call and told
 * the usage after it. The host (gateway) installs the meter; without one,
 * calls are neither limited nor recorded.
 */

import type { CacheTokenCounts, UsageRecord } from './types.js';
import { InternalError } from '../types/errors.js';
import { costLog } from './usage-tracker.js';

export interface ModelCall {
  /** Provider ID, such as `openrouter`, not the client type it runs on. */
  provider: string;
  model: string;
  /** Estimated before the call. */
  inputTokens: number;
  /** Where tokens do not say it, as for an image. */
  cost?: number;
}

export interface FinishedModelCall extends Omit<ModelCall, 'inputTokens'> {
  usage?: CacheTokenCounts & { inputTokens: number; outputTokens: number; totalTokens: number };
  latencyMs: number;
  /** Default: `chat`. */
  requestType?: UsageRecord['requestType'];
  error?: string;
}

export interface ModelCallMeter {
  /** Why the call may not run, or undefined when it may. */
  check(call: ModelCall): Promise<string | undefined>;
  record(call: FinishedModelCall): Promise<void>;
}

/** The call was refused by the budget. Another provider must not be tried instead. */
export class ModelCallBlockedError extends InternalError {
  constructor(reason: string) {
    super(reason);
    this.name = 'ModelCallBlockedError';
  }
}

let meter: ModelCallMeter | null = null;

export function setModelCallMeter(next: ModelCallMeter | null): void {
  meter = next;
}

/** A failing check lets the call run: a budget problem must not stop the assistant. */
export async function checkModelCall(call: ModelCall): Promise<ModelCallBlockedError | undefined> {
  try {
    const reason = await meter?.check(call);
    return reason ? new ModelCallBlockedError(reason) : undefined;
  } catch (error) {
    costLog.warn('Budget check failed, allowing the call:', error);
    return undefined;
  }
}

export async function recordModelCall(call: FinishedModelCall): Promise<void> {
  try {
    await meter?.record(call);
  } catch (error) {
    costLog.warn('Usage of a model call was not recorded:', error);
  }
}
