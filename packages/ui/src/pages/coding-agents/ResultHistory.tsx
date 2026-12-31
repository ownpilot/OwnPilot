import { useEffect, useState } from 'react';
import { codingAgentsApi } from '../../api';
import type { CodingAgentResultRecord } from '../../api/endpoints/coding-agents';
import { Modal } from '../../components/Modal';
import { ChevronDown, ChevronRight } from '../../components/icons';
import { useGateway } from '../../hooks/useWebSocket';
import { ResultCard } from './cards';
import { formatDuration } from './helpers';

const PAGE_SIZE = 20;

export function ResultHistory({ revision }: { revision: number }) {
  const { subscribe } = useGateway();
  const [open, setOpen] = useState(false);
  const [selected, setSelected] = useState<CodingAgentResultRecord | null>(null);
  const [page, setPage] = useState(1);
  const [refresh, setRefresh] = useState(0);
  const [loading, setLoading] = useState(false);
  const [failed, setFailed] = useState(false);
  const [results, setResults] = useState<CodingAgentResultRecord[]>([]);
  const [total, setTotal] = useState(0);
  const pages = Math.ceil(total / PAGE_SIZE);

  useEffect(
    () => subscribe('coding-agent:results:changed', () => setRefresh((value) => value + 1)),
    [subscribe]
  );
  useEffect(() => {
    let stale = false;
    setLoading(true);
    setFailed(false);
    codingAgentsApi
      .listResults(page, PAGE_SIZE)
      .then((response) => {
        if (stale) return;
        const count = response.pagination?.total ?? response.data.length;
        setTotal(count);
        if (page > 1 && !response.data.length) setPage(Math.max(1, Math.ceil(count / PAGE_SIZE)));
        else setResults(response.data);
      })
      .catch(() => {
        if (!stale) setFailed(true);
      })
      .finally(() => {
        if (!stale) setLoading(false);
      });
    return () => {
      stale = true;
    };
  }, [page, revision, refresh]);

  return (
    <div className="border-t border-border dark:border-dark-border">
      <button
        type="button"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="w-full px-3 py-2 flex items-center justify-between text-xs font-medium text-text-muted dark:text-dark-text-muted hover:bg-bg-tertiary dark:hover:bg-dark-bg-tertiary"
      >
        <span>History ({total})</span>
        {open ? <ChevronDown className="w-3.5 h-3.5" /> : <ChevronRight className="w-3.5 h-3.5" />}
      </button>
      {open && (
        <div className="px-3 pb-3 text-xs">
          {failed ? (
            <button className="text-error" onClick={() => setRefresh((value) => value + 1)}>
              Could not load history. Retry
            </button>
          ) : loading ? (
            <p role="status">Loading history…</p>
          ) : !results.length ? (
            <p>No results yet</p>
          ) : (
            <div key={page} className="space-y-1.5 max-h-56 overflow-y-auto">
              {results.map((r) => (
                <ResultCard key={r.id} result={r} onOpen={() => setSelected(r)} />
              ))}
            </div>
          )}
          {pages > 1 && (
            <div className="mt-2 flex items-center justify-between gap-1">
              <button
                disabled={loading || page <= 1}
                className="p-1 text-primary disabled:opacity-40"
                onClick={() => setPage(page - 1)}
              >
                Newer
              </button>
              <span>
                {page} / {pages}
              </span>
              <button
                disabled={loading || page >= pages || page * PAGE_SIZE > 10000}
                className="p-1 text-primary disabled:opacity-40"
                onClick={() => setPage(page + 1)}
              >
                Older
              </button>
            </div>
          )}
        </div>
      )}
      {selected && (
        <Modal
          title="Saved coding task"
          onClose={() => setSelected(null)}
          footer={
            <button
              className="rounded-lg bg-primary px-4 py-2 text-sm text-white"
              onClick={() => setSelected(null)}
            >
              Close
            </button>
          }
        >
          <div className="space-y-4 text-sm [overflow-wrap:anywhere]">
            <div className="flex flex-wrap gap-2 text-xs">
              <span className={selected.success ? 'text-success' : 'text-error'}>
                {selected.success ? 'Completed' : 'Unsuccessful'}
              </span>
              <span>{selected.provider}</span>
              <span>{selected.model}</span>
              <span>{formatDuration(selected.durationMs)}</span>
              <time dateTime={selected.createdAt}>
                {new Date(selected.createdAt).toLocaleString()}
              </time>
            </div>
            {selected.cwd && <p className="font-mono text-xs">{selected.cwd}</p>}
            <section>
              <h4 className="font-semibold mb-1">Prompt</h4>
              <p className="whitespace-pre-wrap">{selected.prompt}</p>
            </section>
            {selected.error && <p className="text-error whitespace-pre-wrap">{selected.error}</p>}
            <section>
              <h4 className="font-semibold mb-1">Output</h4>
              <pre className="p-3 rounded-lg bg-bg-secondary dark:bg-dark-bg-secondary whitespace-pre-wrap text-xs">
                {selected.output || 'No output recorded.'}
              </pre>
            </section>
          </div>
        </Modal>
      )}
    </div>
  );
}
