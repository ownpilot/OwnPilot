/** Files that a platform only gives as an address. */

import type { ChannelAttachment } from '@ownpilot/core/channels';
import { getLog } from '../../services/log.js';
import { isOwner } from '../../services/pairing-service.js';
import { getErrorMessage } from '../../utils/common.js';
import { download } from '../../utils/download.js';

const log = getLog('ChannelFiles');

const MAX_BYTES = 20 * 1024 * 1024;

/** The key of a platform, and the domains that may see it. */
export interface PlatformAuth {
  domains: string[];
  headers: Record<string, string>;
}

/** A message can name a file on any host, so the key goes to the platform only. */
function headersFor(url: string, auth: PlatformAuth | undefined) {
  if (!auth) return undefined;
  const { protocol, hostname } = new URL(url);
  const known = auth.domains.some(
    (domain) => hostname === domain || hostname.endsWith(`.${domain}`)
  );
  return protocol === 'https:' && known ? auth.headers : undefined;
}

/**
 * Adds the content of the files. One that cannot be downloaded stays in the list
 * without it. Anyone can write to a bot, so only files of the owner are fetched.
 */
export async function downloadAttachments(
  attachments: ChannelAttachment[],
  { platform, userId, auth }: { platform: string; userId: string; auth?: PlatformAuth }
): Promise<ChannelAttachment[]> {
  if (attachments.length === 0 || !(await isOwner(platform, userId))) return attachments;
  return Promise.all(
    attachments.map(async (attachment) => {
      if (!attachment.url || attachment.data || (attachment.size ?? 0) > MAX_BYTES)
        return attachment;
      try {
        const { data, mimeType } = await download(attachment.url, MAX_BYTES, {
          headers: headersFor(attachment.url, auth),
        });
        // Slack answers with its sign-in page when the app may not read files.
        if (mimeType === 'text/html' && attachment.mimeType !== 'text/html') {
          throw new Error(
            'got a web page in place of the file; is the permission "files:read" missing?'
          );
        }
        return { ...attachment, data };
      } catch (error) {
        log.warn(`${platform} file not downloaded: ${getErrorMessage(error)}`);
        return attachment;
      }
    })
  );
}
