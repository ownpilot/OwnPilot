/**
 * WhatsApp Session Store (File-based)
 *
 * Wraps Baileys' useMultiFileAuthState() for persistent session storage.
 * Sessions are stored in the app data directory (e.g. %LOCALAPPDATA%\OwnPilot\whatsapp-sessions\).
 * Supports clearing a session for re-authentication (new QR scan).
 */

import { join } from 'node:path';
import { rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import { getLog } from '../../../services/log.js';
import { getDataPath } from '../../../paths/index.js';

const log = getLog('WhatsAppSession');

/** Base directory for WhatsApp sessions — uses the app data root, NOT the codebase. */
function getSessionsBaseDir(): string {
  return join(getDataPath('root'), 'whatsapp-sessions');
}

/** Get the session directory for a specific plugin instance. */
export function getSessionDir(pluginId: string): string {
  // Sanitize pluginId for use as directory name
  const safe = pluginId.replace(/[^a-zA-Z0-9._-]/g, '_');
  return join(getSessionsBaseDir(), safe);
}

/**
 * Clear a session directory to force re-authentication.
 * Next connect() will generate a new QR code.
 */
export async function clearSession(pluginId: string): Promise<void> {
  const sessionDir = getSessionDir(pluginId);
  if (existsSync(sessionDir)) {
    await rm(sessionDir, { recursive: true, force: true });
    log.info(`Cleared WhatsApp session for ${pluginId}`);
  }
}
