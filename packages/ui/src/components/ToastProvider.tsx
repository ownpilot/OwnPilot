/**
 * Toast Notification System with History
 *
 * Provides lightweight, auto-dismissing toast notifications and
 * a persistent notification history accessible via bell icon.
 *
 * Usage:
 *   const toast = useToast();
 *   toast.success('Saved!');
 *   toast.error('Failed to load data');
 *
 *   const { history, unreadCount, markAllAsRead } = useNotificationHistory();
 */

import {
  createContext,
  useContext,
  useState,
  useCallback,
  useEffect,
  useMemo,
  useRef,
  type ReactNode,
} from 'react';
import { Check, X, AlertCircle, AlertTriangle, Info } from './icons';

// Re-export types for external usage
type ToastType = 'success' | 'error' | 'warning' | 'info';

interface NotificationHistoryItem {
  id: string;
  type: ToastType;
  title?: string;
  message: string;
  timestamp: number;
  read: boolean;
}

// ============================================================================
// Types
// ============================================================================

interface Toast {
  id: string;
  type: ToastType;
  title?: string;
  message: string;
  /** Auto-dismiss duration in ms. 0 = persistent. Default 5000. */
  duration: number;
  /** Whether the toast is currently animating out */
  exiting?: boolean;
}

/**
 * Toast actions. The object returned by `useToast()` is referentially stable for
 * the provider's lifetime, so it is safe in effect/callback dependency lists.
 */
interface ToastContextValue {
  addToast: (toast: Omit<Toast, 'id' | 'duration'> & { duration?: number }) => void;
  removeToast: (id: string) => void;
  success: (message: string, title?: string) => void;
  error: (message: string, title?: string) => void;
  warning: (message: string, title?: string) => void;
  info: (message: string, title?: string) => void;
}

/** Notification history. Changes whenever history changes — read it via `useNotificationHistory()`. */
interface NotificationHistoryContextValue {
  history: NotificationHistoryItem[];
  unreadCount: number;
  markAsRead: (id: string) => void;
  markAllAsRead: () => void;
  clearHistory: () => void;
  removeFromHistory: (id: string) => void;
}

// ============================================================================
// Context
// ============================================================================

const ToastContext = createContext<ToastContextValue | null>(null);
const NotificationHistoryContext = createContext<NotificationHistoryContextValue | null>(null);

export function useToast(): ToastContextValue {
  const ctx = useContext(ToastContext);
  if (!ctx) throw new Error('useToast must be used within <ToastProvider>');
  return ctx;
}

export function useNotificationHistory(): NotificationHistoryContextValue {
  const ctx = useContext(NotificationHistoryContext);
  if (!ctx) throw new Error('useNotificationHistory must be used within <ToastProvider>');
  return ctx;
}

// ============================================================================
// Constants
// ============================================================================

const ICONS: Record<ToastType, typeof Check> = {
  success: Check,
  error: AlertCircle,
  warning: AlertTriangle,
  info: Info,
};

const COLORS: Record<ToastType, { bg: string; icon: string; border: string }> = {
  success: {
    bg: 'bg-success/10 dark:bg-success/20',
    icon: 'text-success',
    border: 'border-success/30',
  },
  error: {
    bg: 'bg-error/10 dark:bg-error/20',
    icon: 'text-error',
    border: 'border-error/30',
  },
  warning: {
    bg: 'bg-warning/10 dark:bg-warning/20',
    icon: 'text-warning',
    border: 'border-warning/30',
  },
  info: {
    bg: 'bg-primary/10 dark:bg-primary/20',
    icon: 'text-primary',
    border: 'border-primary/30',
  },
};

const DEFAULT_DURATION: Record<ToastType, number> = {
  success: 3000,
  error: 6000,
  warning: 5000,
  info: 4000,
};

const HISTORY_KEY = 'ownpilot_notification_history';
const MAX_HISTORY_ITEMS = 50;

// ============================================================================
// Toast Item Component
// ============================================================================

function ToastItem({ toast, onRemove }: { toast: Toast; onRemove: (id: string) => void }) {
  const colors = COLORS[toast.type];
  const Icon = ICONS[toast.type];
  const timerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => {
    if (toast.duration > 0) {
      timerRef.current = setTimeout(() => onRemove(toast.id), toast.duration);
    }
    return () => {
      if (timerRef.current) clearTimeout(timerRef.current);
    };
  }, [toast.id, toast.duration, onRemove]);

  return (
    <div
      className={`flex items-start gap-3 px-4 py-3 rounded-lg border shadow-lg
        ${colors.bg} ${colors.border}
        bg-bg-primary/95 dark:bg-dark-bg-secondary/95 backdrop-blur-sm
        ${toast.exiting ? 'animate-slide-out' : 'animate-[slideIn_0.2s_ease-out]'}
        max-w-sm w-full`}
      role="alert"
    >
      <Icon className={`w-5 h-5 mt-0.5 shrink-0 ${colors.icon}`} />
      <div className="flex-1 min-w-0">
        {toast.title && (
          <p className="text-sm font-medium text-text-primary dark:text-dark-text-primary">
            {toast.title}
          </p>
        )}
        <p className="text-sm text-text-secondary dark:text-dark-text-secondary break-words">
          {toast.message}
        </p>
      </div>
      <button
        onClick={() => onRemove(toast.id)}
        className="shrink-0 p-0.5 rounded hover:bg-black/10 dark:hover:bg-white/10 transition-colors"
        aria-label="Dismiss"
      >
        <X className="w-4 h-4 text-text-muted dark:text-dark-text-muted" />
      </button>
    </div>
  );
}

// ============================================================================
// Provider
// ============================================================================

export function ToastProvider({ children }: { children: ReactNode }) {
  const [toasts, setToasts] = useState<Toast[]>([]);
  const [history, setHistory] = useState<NotificationHistoryItem[]>([]);
  const exitTimersRef = useRef(new Map<string, ReturnType<typeof setTimeout>>());
  // Latest toasts for removeToast, so it does not depend on `toasts`: a changing
  // removeToast would re-arm every visible toast's auto-dismiss timer (ToastItem
  // effect deps) and change the useToast() identity on every toast.
  const toastsRef = useRef(toasts);
  toastsRef.current = toasts;

  // Load history from localStorage on mount
  useEffect(() => {
    try {
      const saved = localStorage.getItem(HISTORY_KEY);
      if (saved) {
        const parsed = JSON.parse(saved) as NotificationHistoryItem[];
        // Only load items from last 7 days
        const weekAgo = Date.now() - 7 * 24 * 60 * 60 * 1000;
        setHistory(parsed.filter((item) => item.timestamp > weekAgo));
      }
    } catch {
      // Ignore localStorage errors
    }
  }, []);

  // Persist history to localStorage
  useEffect(() => {
    try {
      localStorage.setItem(HISTORY_KEY, JSON.stringify(history));
    } catch {
      // Ignore localStorage errors
    }
  }, [history]);

  // Clean up animation timers on unmount
  useEffect(() => {
    const timers = exitTimersRef.current;
    return () => {
      for (const timer of timers.values()) clearTimeout(timer);
      timers.clear();
    };
  }, []);

  const addToHistory = useCallback((toast: Toast) => {
    const historyItem: NotificationHistoryItem = {
      id: crypto.randomUUID(),
      type: toast.type,
      title: toast.title,
      message: toast.message,
      timestamp: Date.now(),
      read: false,
    };

    setHistory((prev) => {
      // Add new item at the beginning and keep max 50
      const updated = [historyItem, ...prev].slice(0, MAX_HISTORY_ITEMS);
      return updated;
    });
  }, []);

  const removeToast = useCallback(
    (id: string) => {
      // Prevent double-removal
      if (exitTimersRef.current.has(id)) return;

      // Find toast before removing to add to history
      const toast = toastsRef.current.find((t) => t.id === id);
      if (toast) {
        addToHistory(toast);
      }

      // Mark as exiting first for slide-out animation
      setToasts((prev) => prev.map((t) => (t.id === id ? { ...t, exiting: true } : t)));

      // Remove from DOM after animation completes
      const timer = setTimeout(() => {
        exitTimersRef.current.delete(id);
        setToasts((prev) => prev.filter((t) => t.id !== id));
      }, 300);
      exitTimersRef.current.set(id, timer);
    },
    [addToHistory]
  );

  const addToast = useCallback((input: Omit<Toast, 'id' | 'duration'> & { duration?: number }) => {
    const id = crypto.randomUUID();
    const duration = input.duration ?? DEFAULT_DURATION[input.type];
    setToasts((prev) => {
      // Deduplicate: skip if same message already visible
      if (prev.some((t) => t.message === input.message && !t.exiting)) return prev;
      // Cap at 5 visible toasts — drop oldest
      const capped = prev.length >= 5 ? prev.slice(1) : prev;
      return [...capped, { ...input, id, duration }];
    });
  }, []);

  const success = useCallback(
    (message: string, title?: string) => addToast({ type: 'success', message, title }),
    [addToast]
  );

  const error = useCallback(
    (message: string, title?: string) => addToast({ type: 'error', message, title }),
    [addToast]
  );

  const warning = useCallback(
    (message: string, title?: string) => addToast({ type: 'warning', message, title }),
    [addToast]
  );

  const info = useCallback(
    (message: string, title?: string) => addToast({ type: 'info', message, title }),
    [addToast]
  );

  // History management
  const markAsRead = useCallback((id: string) => {
    setHistory((prev) => prev.map((item) => (item.id === id ? { ...item, read: true } : item)));
  }, []);

  const markAllAsRead = useCallback(() => {
    setHistory((prev) => prev.map((item) => ({ ...item, read: true })));
  }, []);

  const clearHistory = useCallback(() => {
    setHistory([]);
  }, []);

  const removeFromHistory = useCallback((id: string) => {
    setHistory((prev) => prev.filter((item) => item.id !== id));
  }, []);

  // Built only from stable callbacks: identity never changes as toasts/history change.
  const actions = useMemo<ToastContextValue>(
    () => ({ addToast, removeToast, success, error, warning, info }),
    [addToast, removeToast, success, error, warning, info]
  );

  const historyValue = useMemo<NotificationHistoryContextValue>(
    () => ({
      history,
      unreadCount: history.filter((item) => !item.read).length,
      markAsRead,
      markAllAsRead,
      clearHistory,
      removeFromHistory,
    }),
    [history, markAsRead, markAllAsRead, clearHistory, removeFromHistory]
  );

  return (
    <ToastContext.Provider value={actions}>
      <NotificationHistoryContext.Provider value={historyValue}>
        {children}
      </NotificationHistoryContext.Provider>
      {/* Toast container — top-right, stacked */}
      {toasts.length > 0 && (
        <div
          className="fixed top-4 right-16 z-[9998] flex flex-col gap-2 pointer-events-auto"
          aria-live="polite"
        >
          {toasts.map((toast) => (
            <ToastItem key={toast.id} toast={toast} onRemove={removeToast} />
          ))}
        </div>
      )}
    </ToastContext.Provider>
  );
}
