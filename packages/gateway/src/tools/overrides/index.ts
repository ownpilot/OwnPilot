/**
 * Gateway tool overrides — the single place that swaps core's placeholder
 * executors (email, image, audio, expenses) for the real gateway ones.
 *
 * Every registry built with `registerAllTools()` must call this right after it.
 * Core's placeholders report success without doing anything, so a registry
 * that skips this step makes the assistant claim work it never did.
 */

import type { ToolRegistry } from '@ownpilot/core/tools';
import { getLog } from '../../services/log.js';
import { registerAudioOverrides } from './audio.js';
import { registerEmailOverrides } from './email.js';
import { registerExpenseOverrides } from './expense.js';
import { registerImageOverrides } from './image.js';

const log = getLog('ToolOverrides');

let servicesEnsured = false;

/**
 * Executors are swapped synchronously. The Config Center entries the tools
 * read are upserted in the background, once per process: agents are built per
 * conversation and per claw cycle.
 */
export function registerToolOverrides(tools: ToolRegistry, userId: string): void {
  const ensureServices = !servicesEnsured;
  servicesEnsured = true;

  registerImageOverrides(tools, ensureServices).catch((err) =>
    log.warn('registerImageOverrides failed:', String(err))
  );
  registerEmailOverrides(tools, ensureServices).catch((err) =>
    log.warn('registerEmailOverrides failed:', String(err))
  );
  registerAudioOverrides(tools, ensureServices).catch((err) =>
    log.warn('registerAudioOverrides failed:', String(err))
  );
  registerExpenseOverrides(tools, userId);
}
