/** Unified profile directory; scheduling belongs to the same identity. */
import { lazy, Suspense, useCallback, useEffect, useRef, useState } from 'react';
import { useNavigate, useSearchParams } from 'react-router';
import { agentsApi } from '../api/endpoints/agents';
import type { ProfileDirectoryItem, ProfileDirectoryPage } from '../api/endpoints/agents';
import { soulsApi } from '../api/endpoints/souls';
import { useDialog } from '../components/ConfirmDialog';
import { useToast } from '../components/ToastProvider';
import { LoadingSpinner } from '../components/LoadingSpinner';
import { EmptyState } from '../components/EmptyState';
import { Modal } from '../components/Modal';
import { CreateAgentModal } from '../components/CreateAgentModal';
import { EditAgentModal } from '../components/EditAgentModal';
import { AgentDetailPanel } from '../components/AgentDetailPanel';
import { AgentCard } from './autonomous/components/AgentCard';
import { fromSoul, type UnifiedAgent } from './autonomous/types';
import { Bot, AlertTriangle, RefreshCw } from '../components/icons';

const ScheduledCreator = lazy(() =>
  import('./autonomous/components/CreateAgentWizard').then((module) => ({
    default: module.CreateAgentWizard,
  }))
);
const AIDesigner = lazy(() =>
  import('./autonomous/components/AIChatCreator').then((module) => ({
    default: module.AIChatCreator,
  }))
);

export function AgentsPage() {
  const navigate = useNavigate();
  const toast = useToast();
  const { confirm } = useDialog();
  const [params, setParams] = useSearchParams();
  const kind =
    params.get('filter') === 'scheduled'
      ? 'scheduled'
      : params.get('filter') === 'chat'
        ? 'chat'
        : 'all';
  const search = params.get('search') ?? '';
  const offset = Math.min(
    10000,
    Math.max(0, Number.parseInt(params.get('offset') ?? '0', 10) || 0)
  );
  const createMode = params.get('create');
  const [query, setQuery] = useState(search);
  const [directory, setDirectory] = useState<ProfileDirectoryPage | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [selected, setSelected] = useState<ProfileDirectoryItem | null>(null);
  const [editing, setEditing] = useState<string | null>(null);
  const [busy, setBusy] = useState<string | null>(null);
  const requestId = useRef(0);

  const updateParams = (values: Record<string, string | null>) =>
    setParams(
      (current) => {
        const next = new URLSearchParams(current);
        for (const [key, value] of Object.entries(values)) {
          if (value) next.set(key, value);
          else next.delete(key);
        }
        return next;
      },
      { replace: true }
    );
  const closeCreator = () => updateParams({ create: null });
  const refresh = useCallback(async () => {
    const request = ++requestId.current;
    setLoading(true);
    setError(null);
    try {
      const result = await agentsApi.listProfiles({ kind, search, offset });
      if (request === requestId.current) setDirectory(result);
    } catch (failure) {
      if (request === requestId.current)
        setError(failure instanceof Error ? failure.message : 'Failed to load profiles');
    } finally {
      if (request === requestId.current) setLoading(false);
    }
  }, [kind, search, offset]);
  useEffect(() => {
    void refresh();
    return () => {
      requestId.current++;
    };
  }, [refresh]);
  useEffect(() => {
    setQuery(search);
  }, [search]);

  useEffect(() => {
    setSelected(null);
  }, [kind, search, offset]);

  const chat = (item: ProfileDirectoryItem) =>
    navigate(
      '/?' +
        new URLSearchParams({
          agent: item.id,
          provider: item.provider,
          model: item.model,
        }).toString()
    );
  const runAction = async (id: string, action: () => Promise<unknown>, message: string) => {
    if (busy) return;
    setBusy(id);
    try {
      await action();
      toast.success(message);
      await refresh();
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : 'Profile action failed');
    } finally {
      setBusy(null);
    }
  };
  const setSchedule = (item: ProfileDirectoryItem, enabled: boolean) => {
    const profile = item.scheduledProfile;
    if (!profile) return;
    if (enabled && !profile.heartbeat.checklist.length) {
      navigate(`/agents/profiles/${encodeURIComponent(item.id)}`);
      return;
    }
    void runAction(
      item.id,
      () => soulsApi.update(item.id, { heartbeat: { ...profile.heartbeat, enabled } }),
      enabled ? 'Schedule enabled' : 'Schedule paused'
    );
  };
  const removeChatProfile = async (item: ProfileDirectoryItem) => {
    if (!(await confirm({ message: `Delete chat profile "${item.name}"?`, variant: 'danger' })))
      return;
    await runAction(
      item.id,
      async () => {
        await agentsApi.delete(item.id);
        setSelected((current) => (current?.id === item.id ? null : current));
      },
      'Chat profile deleted'
    );
  };
  const created = () => {
    closeCreator();
    void refresh();
  };

  return (
    <div className="flex h-full min-h-0 flex-col">
      <header className="flex flex-wrap items-center justify-between gap-3 border-b border-border px-4 py-4 dark:border-dark-border sm:px-6">
        <div>
          <h2 className="text-lg font-semibold text-text-primary dark:text-dark-text-primary">
            Profiles
          </h2>
          <p className="text-sm text-text-muted dark:text-dark-text-muted">
            Reusable identity, chat settings, and scheduled tasks.
          </p>
        </div>
        <button
          onClick={() => updateParams({ create: 'choose' })}
          className="rounded-lg bg-primary px-4 py-2 text-sm text-white"
        >
          New Profile
        </button>
      </header>
      <div className="min-h-0 flex-1 overflow-auto p-4 sm:p-6">
        <div className="mb-4 flex flex-wrap items-center gap-3">
          <form
            onSubmit={(event) => {
              event.preventDefault();
              updateParams({ search: query.trim() || null, offset: null });
            }}
            className="flex min-w-0 gap-2"
          >
            <input
              aria-label="Search profiles"
              value={query}
              onChange={(event) => setQuery(event.target.value)}
              maxLength={200}
              placeholder="Search profiles..."
              className="min-w-0 rounded-lg border border-border bg-bg-primary px-3 py-2 text-sm dark:border-dark-border dark:bg-dark-bg-primary"
            />
            <button className="text-sm text-primary" type="submit">
              Search
            </button>
          </form>
          <select
            aria-label="Profile filter"
            value={kind}
            onChange={(event) =>
              updateParams({
                filter: event.target.value === 'all' ? null : event.target.value,
                offset: null,
              })
            }
            className="rounded-lg border border-border bg-bg-primary px-3 py-2 text-sm dark:border-dark-border dark:bg-dark-bg-primary"
          >
            <option value="all">All profiles</option>
            <option value="chat">Chat only</option>
            <option value="scheduled">With scheduled tasks</option>
          </select>
          <button
            onClick={() => void refresh()}
            aria-label="Refresh profiles"
            className="text-sm text-primary"
          >
            Refresh
          </button>
        </div>
        {loading ? (
          <LoadingSpinner message="Loading profiles..." />
        ) : error ? (
          <EmptyState
            icon={AlertTriangle}
            title="Failed to load profiles"
            description={error}
            action={{ label: 'Try Again', onClick: () => void refresh(), icon: RefreshCw }}
          />
        ) : !directory?.items.length ? (
          <EmptyState
            icon={Bot}
            title={
              offset > 0
                ? 'No profiles on this page'
                : search || kind !== 'all'
                  ? 'No profiles match your filters'
                  : 'No profiles yet'
            }
            description="Create a reusable profile and configure the capabilities you need."
            action={
              offset > 0
                ? { label: 'First page', onClick: () => updateParams({ offset: null }) }
                : { label: 'Create Profile', onClick: () => updateParams({ create: 'choose' }) }
            }
          />
        ) : (
          <>
            <p className="mb-3 text-xs text-text-muted dark:text-dark-text-muted">
              {offset + 1}–{offset + directory.items.length} of {directory.total} profiles
            </p>
            <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
              {directory.items.map((item) => {
                const model: UnifiedAgent = item.scheduledProfile
                  ? {
                      ...fromSoul(item.scheduledProfile, []),
                      name: item.name,
                      provider: item.provider,
                      model: item.model,
                    }
                  : {
                      id: item.id,
                      kind: 'chat',
                      name: item.name,
                      emoji: '👤',
                      role: 'Chat profile',
                      mission: '',
                      status: 'idle',
                      provider: item.provider,
                      model: item.model,
                    };
                return (
                  <div
                    key={item.id}
                    aria-busy={busy === item.id}
                    className={busy === item.id ? 'pointer-events-none opacity-60' : ''}
                  >
                    <AgentCard
                      agent={model}
                      onView={item.scheduledProfile ? undefined : () => setSelected(item)}
                      onChat={item.hasChatProfile ? () => chat(item) : undefined}
                      onConfigure={item.hasChatProfile ? () => setEditing(item.id) : undefined}
                      onDelete={
                        !item.scheduledProfile && item.hasChatProfile
                          ? () => void removeChatProfile(item)
                          : undefined
                      }
                      onPause={item.scheduledProfile ? () => setSchedule(item, false) : undefined}
                      onResume={item.scheduledProfile ? () => setSchedule(item, true) : undefined}
                      onTestRun={
                        item.scheduledProfile
                          ? () =>
                              void runAction(
                                item.id,
                                () => soulsApi.runTest(item.id),
                                'Profile test completed'
                              )
                          : undefined
                      }
                    />
                    {!item.hasChatProfile && (
                      <p className="mt-1 text-xs text-warning">
                        Chat configuration missing. Scheduled profile settings remain available.
                      </p>
                    )}
                  </div>
                );
              })}
            </div>
            <div className="mt-4 flex justify-between text-sm text-primary">
              <button
                disabled={offset === 0}
                onClick={() =>
                  updateParams({ offset: String(Math.max(0, offset - directory.limit)) })
                }
                className="disabled:opacity-40"
              >
                Previous
              </button>
              <button
                disabled={!directory.hasMore}
                onClick={() => updateParams({ offset: String(offset + directory.limit) })}
                className="disabled:opacity-40"
              >
                Next
              </button>
            </div>
          </>
        )}
      </div>
      {createMode === 'choose' && (
        <Modal title="Create Profile" onClose={closeCreator}>
          <div className="space-y-3">
            <button
              onClick={() => updateParams({ create: '1' })}
              className="block w-full rounded-lg border border-border p-4 text-left dark:border-dark-border"
            >
              <strong>Chat profile</strong>
              <p className="text-sm text-text-muted">
                Save a model, instructions, and tool preferences.
              </p>
            </button>
            <button
              onClick={() => updateParams({ create: 'scheduled' })}
              className="block w-full rounded-lg border border-border p-4 text-left dark:border-dark-border"
            >
              <strong>Scheduled tasks</strong>
              <p className="text-sm text-text-muted">
                Create a profile with a mission, checklist, schedule, and budget.
              </p>
            </button>
            <button
              onClick={() => updateParams({ create: 'ai' })}
              className="block w-full rounded-lg border border-border p-4 text-left dark:border-dark-border"
            >
              <strong>Design with AI</strong>
              <p className="text-sm text-text-muted">
                Review an AI proposal for scheduled profile tasks.
              </p>
            </button>
          </div>
        </Modal>
      )}
      {createMode === '1' && (
        <CreateAgentModal
          onClose={closeCreator}
          onCreated={() => {
            toast.success('Chat profile created');
            localStorage.setItem('ownpilot-wizard-agent', 'true');
            created();
          }}
        />
      )}
      <Suspense fallback={<LoadingSpinner message="Loading profile form..." />}>
        {createMode === 'scheduled' && (
          <ScheduledCreator onClose={closeCreator} onCreated={created} />
        )}
        {createMode === 'ai' && <AIDesigner onClose={closeCreator} onCreated={created} />}
      </Suspense>
      {editing && (
        <EditAgentModal
          agentId={editing}
          onClose={() => setEditing(null)}
          onUpdated={(updated) => {
            setSelected((current) =>
              current?.id === updated.id ? { ...current, ...updated } : current
            );
            setEditing(null);
            void refresh();
          }}
        />
      )}
      {selected && (
        <AgentDetailPanel
          agent={selected}
          onClose={() => setSelected(null)}
          onChat={() => chat(selected)}
        />
      )}
    </div>
  );
}
