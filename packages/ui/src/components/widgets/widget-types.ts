import type { ChatWidgetName } from '@ownpilot/core/chat-widgets';

export type WidgetType = ChatWidgetName;

export type WidgetTone = 'default' | 'info' | 'success' | 'warning' | 'danger';

/**
 * There is deliberately no per-widget payload interface here.
 *
 * Widget `data` arrives as JSON the model wrote, so it can be any shape or
 * malformed. Every widget takes `data: unknown` and narrows it at the point of
 * use; declaring `data: CodeData` would assert a shape nothing guarantees and
 * switch the compiler off exactly where the runtime guards live. A set of such
 * interfaces existed here, unused by any widget, and was removed rather than
 * wired up. The authoritative payload examples are in the system prompt
 * (`gateway/src/services/agent/prompt.ts`), which is what the model reads.
 */

// Widget component props (internal)
export interface WidgetProps {
  data: unknown;
  tone?: WidgetTone;
  title?: string;
}
