/**
 * The inbox of quick captures: each one becomes a task, a note or a bookmark, or goes away.
 */

import { useEffect, useState, type ComponentType } from 'react';
import {
  AlertTriangle,
  Bookmark,
  CheckCircle2,
  FileText,
  Lightbulb,
  Plus,
  RefreshCw,
  Trash2,
} from '../components/icons';
import { capturesApi } from '../api';
import type { Capture, CaptureTarget } from '../api';
import { useDialog } from '../components/ConfirmDialog';
import { EmptyState } from '../components/EmptyState';
import { QuickAddModal } from '../components/QuickAddModal';
import { SkeletonCard } from '../components/Skeleton';
import { useToast } from '../components/ToastProvider';
import { useDebouncedCallback } from '../hooks';
import { usePageData } from '../hooks/usePageData';
import { useGateway } from '../hooks/useWebSocket';
import { timeAgo } from '../utils/formatters';

const TARGETS: Array<{
  as: Exclude<CaptureTarget, 'discarded'>;
  label: string;
  icon: ComponentType<{ className?: string }>;
}> = [
  { as: 'task', label: 'Task', icon: CheckCircle2 },
  { as: 'note', label: 'Note', icon: FileText },
  { as: 'bookmark', label: 'Bookmark', icon: Bookmark },
];

export function CapturesPage() {
  const { confirm } = useDialog();
  const toast = useToast();
  const { subscribe } = useGateway();
  const [isAdding, setIsAdding] = useState(false);
  const [busyId, setBusyId] = useState<string | null>(null);
  const { data, isLoading, error, refetch } = usePageData(() => capturesApi.inbox(), [], {
    errorMessage: 'Failed to load captures',
  });
  const captures = data?.inbox ?? [];
  const total = data?.totalUnprocessed ?? 0;

  const refreshSoon = useDebouncedCallback(() => refetch({ silent: true }), 500);
  useEffect(
    () =>
      subscribe<{ entity: string }>('data:changed', ({ entity }) => {
        if (entity === 'capture') refreshSoon();
      }),
    [subscribe, refreshSoon]
  );

  const run = async (id: string, action: () => Promise<unknown>, done: string) => {
    setBusyId(id);
    try {
      await action();
      toast.success(done);
      await refetch({ silent: true });
    } catch {
      // The API client reports the error
    } finally {
      setBusyId(null);
    }
  };

  const handleDelete = async (capture: Capture) => {
    const sure = await confirm({ message: 'Delete this capture?', variant: 'danger' });
    if (sure) await run(capture.id, () => capturesApi.delete(capture.id), 'Capture deleted');
  };

  return (
    <div className="flex flex-col h-full">
      <header className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-border dark:border-dark-border">
        <div>
          <h2 className="text-lg font-semibold text-text-primary dark:text-dark-text-primary">
            Captures
          </h2>
          <p className="text-sm text-text-muted dark:text-dark-text-muted">
            {total} to sort
            {total > captures.length && captures.length > 0
              ? `, the newest ${captures.length} are shown`
              : ''}
          </p>
        </div>
        <button
          onClick={() => setIsAdding(true)}
          className="flex items-center gap-2 px-4 py-2 bg-primary hover:bg-primary-dark text-white rounded-lg transition-colors"
        >
          <Plus className="w-4 h-4" />
          Capture
        </button>
      </header>

      <div className="flex-1 overflow-y-auto p-4 sm:p-6 animate-fade-in-up">
        {isLoading ? (
          <SkeletonCard count={3} />
        ) : error ? (
          <EmptyState
            icon={AlertTriangle}
            title="Failed to load captures"
            variant="card"
            action={{ label: 'Try Again', onClick: () => void refetch(), icon: RefreshCw }}
          />
        ) : captures.length === 0 ? (
          <EmptyState
            icon={Lightbulb}
            title="Nothing to sort"
            description="Write down a thought now and decide later whether it becomes a task, a note or a bookmark. You can also ask your assistant to sort them."
            variant="card"
            iconBgColor="bg-amber-500/10 dark:bg-amber-500/20"
            iconColor="text-amber-500"
            action={{ label: 'Capture', onClick: () => setIsAdding(true), icon: Plus }}
          />
        ) : (
          <ul className="space-y-3 max-w-3xl">
            {captures.map((capture) => (
              <li
                key={capture.id}
                className="card-elevated p-4 bg-bg-secondary dark:bg-dark-bg-secondary border border-border dark:border-dark-border rounded-lg"
              >
                <p className="whitespace-pre-wrap break-words text-text-primary dark:text-dark-text-primary">
                  {capture.content}
                </p>
                <p className="mt-1 text-xs text-text-muted dark:text-dark-text-muted">
                  {[capture.type, timeAgo(capture.createdAt), ...capture.tags].join(' · ')}
                </p>
                <div className="mt-3 flex flex-wrap items-center gap-2">
                  {TARGETS.filter(({ as }) => as !== 'bookmark' || capture.url).map(
                    ({ as, label, icon: Icon }) => (
                      <button
                        key={as}
                        disabled={busyId !== null}
                        onClick={() =>
                          void run(
                            capture.id,
                            () => capturesApi.process(capture.id, as),
                            `Saved as a ${as}`
                          )
                        }
                        aria-label={`Save as a ${as}`}
                        className="flex items-center gap-1.5 px-3 py-1.5 text-sm rounded-lg bg-bg-tertiary dark:bg-dark-bg-tertiary text-text-secondary dark:text-dark-text-secondary hover:text-primary disabled:opacity-50 transition-colors"
                      >
                        <Icon className="w-4 h-4" />
                        {label}
                      </button>
                    )
                  )}
                  <button
                    disabled={busyId !== null}
                    onClick={() => void handleDelete(capture)}
                    aria-label="Delete capture"
                    className="ml-auto p-1.5 text-text-muted dark:text-dark-text-muted hover:text-error disabled:opacity-50 transition-colors"
                  >
                    <Trash2 className="w-4 h-4" />
                  </button>
                </div>
              </li>
            ))}
          </ul>
        )}
      </div>

      {isAdding && (
        <QuickAddModal
          type="capture"
          onClose={() => setIsAdding(false)}
          onCreated={() => void refetch({ silent: true })}
        />
      )}
    </div>
  );
}
