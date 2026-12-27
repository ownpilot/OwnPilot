/**
 * RealtimeBridge
 *
 * Invisible side-effect component that wires WebSocket events and API errors
 * to the UI (toasts, badge counts). Renders nothing — mount once in Layout.
 */

import { useEffect } from 'react';
import { useGateway } from '../hooks/useWebSocket';
import { useDesktopNotifications } from '../hooks/useDesktopNotifications';
import { useToast } from './ToastProvider';
import { apiClient } from '../api/client';

export interface BadgeCounts {
  inbox: number;
  tasks: number;
}

const TOASTS = ['info', 'success', 'warning', 'error'] as const;

interface RealtimeBridgeProps {
  onBadgeUpdate: (updater: (prev: BadgeCounts) => BadgeCounts) => void;
}

export function RealtimeBridge({ onBadgeUpdate }: RealtimeBridgeProps) {
  const { subscribe } = useGateway();
  const toast = useToast();
  const { notify } = useDesktopNotifications();

  // Wire apiClient error listener → toast
  useEffect(() => {
    return apiClient.addOnError((error) => {
      // Skip network errors — they're transient and the connection indicator covers it
      if (error.code === 'NETWORK_ERROR') return;
      // Skip 401 — handled by AuthProvider (redirect to login)
      if (error.status === 401) return;
      toast.error(error.message, 'API Error');
    });
  }, [toast]);

  // WS: system:notification → toast, and a desktop notification when the tab is in the background
  useEffect(() => {
    return subscribe<{ message: string; type?: string; action?: string }>(
      'system:notification',
      (data) => {
        const method = TOASTS.find((type) => type === data.type) ?? 'info';
        toast[method](data.message);
        // A message of a channel has its own, below.
        if (data.action !== 'channel:message') {
          notify('OwnPilot', { body: data.message, tag: `notification-${data.message}` });
        }
      }
    );
  }, [subscribe, toast, notify]);

  // WS: channel:message → increment inbox badge
  useEffect(() => {
    return subscribe('channel:message', () => {
      onBadgeUpdate((prev) => ({ ...prev, inbox: prev.inbox + 1 }));
    });
  }, [subscribe, onBadgeUpdate]);

  // WS: data:changed → increment tasks badge when new tasks are created
  useEffect(() => {
    return subscribe<{ entity: string; action: string }>('data:changed', (data) => {
      if (data.entity === 'task' && data.action === 'created') {
        onBadgeUpdate((prev) => ({ ...prev, tasks: prev.tasks + 1 }));
      }
    });
  }, [subscribe, onBadgeUpdate]);

  // Desktop notification: incoming channel messages
  useEffect(() => {
    return subscribe<{ sender?: string; content?: string }>('channel:message', (data) => {
      const sender = data.sender || 'New message';
      const body = data.content
        ? data.content.length > 120
          ? data.content.slice(0, 120) + '...'
          : data.content
        : 'You have a new message';
      notify(sender, { body, tag: 'channel-message' });
    });
  }, [subscribe, notify]);

  // Desktop notification: trigger execution failures
  useEffect(() => {
    return subscribe<{ triggerName?: string; status?: string; error?: string }>(
      'trigger:executed',
      (data) => {
        if (data.status === 'failure') {
          notify(`Trigger failed: ${data.triggerName || 'Unknown'}`, {
            body: data.error || 'Trigger execution failed',
            tag: 'trigger-failure',
          });
        }
      }
    );
  }, [subscribe, notify]);

  // Coding agent session state changes → toast
  useEffect(() => {
    return subscribe<{ sessionId: string; state: string }>('coding-agent:session:state', (data) => {
      if (data.state === 'completed') {
        toast.success('Coding agent session completed');
      } else if (data.state === 'failed') {
        toast.error('Coding agent session failed');
      } else if (data.state === 'terminated') {
        toast.warning('Coding agent session terminated');
      }
    });
  }, [subscribe, toast]);

  return null;
}
