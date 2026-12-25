/**
 * Chat widgets: the `<widget>` tags a model may write in an answer.
 *
 * The web UI bundles this module, so nothing here may import from the rest of
 * core or from Node.js.
 */

export {
  CHAT_WIDGET_TAG_NAMES,
  canonicalWidgetName,
  chatWidgetKind,
  type ChatWidgetKind,
  type ChatWidgetName,
} from './names.js';
export { isRecord, normalizeWidgetData } from './normalize.js';
export {
  findIncompleteWidget,
  splitChatWidgets,
  type ChatContentPart,
  type ChatWidget,
} from './parse.js';
