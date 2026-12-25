/**
 * Universal Channel Protocol (UCP)
 *
 * Rich message normalization layer for multi-platform channel support.
 * Extends the existing ChannelPluginAPI system with:
 * - Rich content types (buttons, forms, cards, media, location, etc.)
 * - Channel capability negotiation and auto-degradation
 * - Cross-channel bridging
 * - UCP pipeline (middleware chain for channel-level processing)
 * - Language detection, rate limiting, thread tracking
 */

// Types
export type {
  UCPContentType,
  UCPButton,
  UCPFormField,
  UCPContent,
  UCPIdentity,
  UCPMetadata,
  UCPMessage,
  BridgeDirection,
  UCPBridgeConfig,
} from './types.js';

// Bridge
export {
  UCPBridgeManager,
  isSafeRegexPattern,
  type BridgeStore,
  type BridgeSendFn,
} from './bridge.js';
