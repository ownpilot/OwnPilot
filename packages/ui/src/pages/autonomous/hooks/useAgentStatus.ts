/**
 * Calls back when a scheduled agent has finished a heartbeat.
 */

import { useEffect, useRef } from 'react';
import { useGateway } from '../../../hooks/useWebSocket';

export function useAgentStatus(onUpdate: () => void): { isConnected: boolean } {
  const { subscribe, status } = useGateway();
  const onUpdateRef = useRef(onUpdate);
  onUpdateRef.current = onUpdate;

  useEffect(() => subscribe('soul:heartbeat:completed', () => onUpdateRef.current()), [subscribe]);

  return { isConnected: status === 'connected' };
}
