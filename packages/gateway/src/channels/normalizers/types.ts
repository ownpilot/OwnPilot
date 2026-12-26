import type { ChannelIncomingMessage } from '@ownpilot/core/channels';
import type { NormalizedAttachment } from '@ownpilot/core/services';

export interface NormalizedIncoming {
  text: string;
  /** With the content as base64 data URIs */
  attachments?: NormalizedAttachment[];
}

export interface ChannelNormalizer {
  platform: string;
  normalizeIncoming(message: ChannelIncomingMessage): Promise<NormalizedIncoming>;
  normalizeOutgoing(response: string): string;
}
