/**
 * Gateway tool overrides — the single place that swaps core's placeholder
 * executors (email, image, audio, PDF, expenses) for the real gateway ones.
 *
 * Every registry built with `registerAllTools()` must call this right after it:
 * core's own only say that the gateway is needed.
 */

import type { ToolRegistry } from '@ownpilot/core/tools';
import { registerAudioOverrides } from './audio.js';
import { registerEmailOverrides } from './email.js';
import { registerExpenseOverrides } from './expense.js';
import { registerImageOverrides } from './image.js';
import { registerPdfOverrides } from './pdf.js';

export function registerToolOverrides(tools: ToolRegistry, userId: string): void {
  registerImageOverrides(tools);
  registerEmailOverrides(tools);
  registerAudioOverrides(tools);
  registerPdfOverrides(tools);
  registerExpenseOverrides(tools, userId);
}
