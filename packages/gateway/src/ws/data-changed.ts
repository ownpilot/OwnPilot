/**
 * Tell open UIs that stored data changed, so that they load it again.
 */

import { getEventSystem } from '@ownpilot/core/events';
import { getLog } from '../services/log.js';
import type { ServerEvents } from './types.js';

type DataChange = ServerEvents['data:changed'];

const log = getLog('DataChanged');

/** For services: they reach the WebSocket server through the event system only. */
export function notifyDataChanged(
  entity: DataChange['entity'],
  action: DataChange['action'],
  id?: string
): void {
  try {
    getEventSystem().emit('gateway.data.changed', 'gateway', { entity, action, id });
  } catch (error) {
    // The change itself is stored: a UI that misses it must not undo that.
    log.warn('Could not report a data change', { entity, action, error: String(error) });
  }
}
