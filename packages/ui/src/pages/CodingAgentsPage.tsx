/**
 * Coding Agents Page
 *
 * Interactive terminal sessions for external AI coding agents
 * (Claude Code, Codex, Gemini CLI). Split panel layout:
 * left sidebar for session list + provider status,
 * right panel for live xterm.js terminal.
 */

import { useState, useEffect, useCallback } from 'react';
import { useToast } from '../components/ToastProvider';
import {
  RefreshCw,
  Terminal,
  Plus,
  StopCircle,
  ChevronDown,
  ChevronRight,
} from '../components/icons';
import { XTerminal } from '../components/XTerminal';
import { AutoModePanel } from '../components/AutoModePanel';
import { AcpPanel } from '../components/AcpPanel';
import { ResultHistory } from './coding-agents/ResultHistory';
import { NewSessionModal } from './coding-agents/NewSessionModal';
import { SessionCard, StateBadge, ProviderStatusCard } from './coding-agents/cards';
import { codingAgentsApi } from '../api';
import type {
  CodingAgentStatus,
  CodingAgentSession,
  CodingAgentSessionState,
  CreateCodingSessionInput,
} from '../api/endpoints/coding-agents';
import { useGateway } from '../hooks/useWebSocket';

import { PROVIDER_META, PROVIDER_COLORS } from './CodingAgentsPage.constants';

// =============================================================================
// Main Component
// =============================================================================

export function CodingAgentsPage() {
  const toast = useToast();
  const { subscribe } = useGateway();

  // State
  const [sessions, setSessions] = useState<CodingAgentSession[]>([]);
  const [statuses, setStatuses] = useState<CodingAgentStatus[]>([]);
  const [historyRevision, refreshHistory] = useState(0);
  const [activeSessionId, setActiveSessionId] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [showNewSession, setShowNewSession] = useState(false);
  const [showProviders, setShowProviders] = useState(false);
  const [viewMode, setViewMode] = useState<'structured' | 'terminal'>('terminal');

  // Fetch data
  const fetchAll = useCallback(async () => {
    try {
      setIsLoading(true);
      const [sessionsData, statusData] = await Promise.all([
        codingAgentsApi.listSessions(),
        codingAgentsApi.status(),
      ]);
      setSessions(sessionsData);
      setStatuses(statusData);
    } catch (err) {
      toast.error(err instanceof Error ? err.message : 'Failed to load data');
    } finally {
      setIsLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    fetchAll();
  }, [fetchAll]);

  // Listen for session state changes via WS
  useEffect(() => {
    const unsubCreated = subscribe<{ session: CodingAgentSession }>(
      'coding-agent:session:created',
      (payload) => {
        setSessions((prev) => {
          // Deduplicate — REST response may have already added this session
          if (prev.some((s) => s.id === payload.session.id)) return prev;
          return [...prev, payload.session];
        });
      }
    );

    const unsubState = subscribe<{
      sessionId: string;
      state: CodingAgentSessionState;
      error?: string;
      acpClosed?: boolean;
      completedAt?: string;
    }>('coding-agent:session:state', (payload) => {
      setSessions((prev) =>
        prev.map((s) =>
          s.id === payload.sessionId
            ? {
                ...s,
                state: payload.state,
                error: payload.error,
                acpClosed: payload.acpClosed ?? s.acpClosed,
                completedAt: ['completed', 'terminated', 'failed'].includes(payload.state)
                  ? (payload.completedAt ?? s.completedAt ?? new Date().toISOString())
                  : undefined,
              }
            : s
        )
      );
    });

    return () => {
      unsubCreated();
      unsubState();
    };
  }, [subscribe]);

  // Create session
  const handleCreateSession = useCallback(
    async (input: CreateCodingSessionInput) => {
      try {
        const session = await codingAgentsApi.createSession(input);
        setSessions((prev) => {
          if (prev.some((s) => s.id === session.id)) return prev;
          return [...prev, session];
        });
        setActiveSessionId(session.id);
        setShowNewSession(false);
        toast.success(`Session started with ${input.provider}`);
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Failed to create session');
      }
    },
    [toast]
  );

  // Terminate session
  const handleTerminate = useCallback(
    async (sessionId: string) => {
      try {
        await codingAgentsApi.terminateSession(sessionId);
        setSessions((prev) =>
          prev.map((s) =>
            s.id === sessionId ? { ...s, state: 'terminated' as CodingAgentSessionState } : s
          )
        );
        toast.success('Session terminated');
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Failed to terminate');
      }
    },
    [toast]
  );

  const activeSession = sessions.find((s) => s.id === activeSessionId);

  const isAcp = activeSession?.acpEnabled || activeSession?.acp?.enabled;

  const activeSessions = sessions.filter(
    (s) => s.state === 'starting' || s.state === 'running' || s.state === 'waiting'
  );

  return (
    <div className="flex flex-col flex-1 min-h-0">
      {/* Header */}
      <header className="flex items-center justify-between gap-2 px-3 sm:px-6 py-3 border-b border-border dark:border-dark-border">
        <div>
          <h2 className="text-lg font-semibold text-text-primary dark:text-dark-text-primary">
            Coding Agents
          </h2>
          <p className="text-sm text-text-muted dark:text-dark-text-muted">
            {activeSessions.length} active sessions
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => {
              void fetchAll();
              refreshHistory((value) => value + 1);
            }}
            disabled={isLoading}
            className="p-2 rounded-lg text-text-muted dark:text-dark-text-muted hover:bg-bg-tertiary dark:hover:bg-dark-bg-tertiary transition-colors disabled:opacity-50"
            title="Refresh"
          >
            <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
          </button>
          <button
            onClick={() => setShowNewSession(true)}
            disabled={activeSessions.length >= 3}
            className="px-3 py-1.5 rounded-lg bg-primary text-white text-sm font-medium hover:bg-primary/90 transition-colors disabled:opacity-50 inline-flex items-center gap-1.5"
            title={activeSessions.length >= 3 ? 'Maximum 3 concurrent sessions' : 'New session'}
          >
            <Plus className="w-4 h-4" />
            New Session
          </button>
        </div>
      </header>

      {/* Session list and terminal */}
      <div className="flex-1 flex min-h-0">
        {/* Left sidebar: session list */}
        <div
          className={`w-full md:w-64 flex-shrink-0 border-r border-border dark:border-dark-border overflow-y-auto flex-col ${activeSession ? 'hidden md:flex' : 'flex'}`}
        >
          {/* Sessions */}
          <div className="flex-1 p-3 space-y-1.5">
            {sessions.length === 0 && !isLoading && (
              <div className="text-center py-8 text-text-muted dark:text-dark-text-muted text-sm">
                <Terminal className="w-8 h-8 mx-auto mb-2 opacity-30" />
                <p>No sessions yet</p>
                <p className="text-xs mt-1">Click "New Session" to start</p>
              </div>
            )}

            {sessions.map((session) => (
              <SessionCard
                key={session.id}
                session={session}
                active={session.id === activeSessionId}
                onClick={() => setActiveSessionId(session.id)}
                onTerminate={() => handleTerminate(session.id)}
              />
            ))}
          </div>

          <ResultHistory revision={historyRevision} />

          {/* Provider status (collapsible) */}
          <div className="border-t border-border dark:border-dark-border">
            <button
              onClick={() => setShowProviders(!showProviders)}
              className="w-full px-3 py-2 flex items-center justify-between text-xs font-medium text-text-muted dark:text-dark-text-muted hover:bg-bg-tertiary dark:hover:bg-dark-bg-tertiary transition-colors"
            >
              <span>Provider Status</span>
              {showProviders ? (
                <ChevronDown className="w-3.5 h-3.5" />
              ) : (
                <ChevronRight className="w-3.5 h-3.5" />
              )}
            </button>

            {showProviders && (
              <div className="px-3 pb-3 space-y-2">
                {statuses.map((status) => (
                  <ProviderStatusCard key={status.provider} status={status} />
                ))}
              </div>
            )}
          </div>
        </div>

        {/* Right panel: session view with toggle */}
        <div
          className={`flex-1 min-w-0 min-h-0 flex-col ${activeSession ? 'flex' : 'hidden md:flex'}`}
        >
          {activeSession ? (
            <>
              <button
                onClick={() => setActiveSessionId(null)}
                className="md:hidden shrink-0 text-left px-3 py-2 text-sm text-primary"
              >
                ← All sessions
              </button>
              {/* Session header bar */}
              <div
                className={`${isAcp ? 'hidden' : 'flex'} px-3 py-2 bg-bg-secondary dark:bg-dark-bg-secondary border-b border-border dark:border-dark-border flex-wrap items-center gap-2 text-sm shrink-0`}
              >
                <div
                  className={`w-6 h-6 rounded flex items-center justify-center text-xs font-bold ${PROVIDER_COLORS[activeSession.provider] ?? 'bg-gray-500/20'}`}
                >
                  {PROVIDER_META[activeSession.provider]?.icon ?? '?'}
                </div>
                <div className="flex-1 min-w-0">
                  <span className="font-medium text-text-primary dark:text-dark-text-primary truncate block">
                    {activeSession.displayName}
                  </span>
                </div>

                {/* View toggle */}
                {activeSession.mode === 'auto' && !isAcp && (
                  <div className="flex items-center bg-bg-tertiary dark:bg-dark-bg-tertiary rounded-md p-0.5">
                    <button
                      onClick={() => setViewMode('terminal')}
                      className={`px-2 py-0.5 rounded text-xs font-medium transition-colors ${
                        viewMode === 'terminal'
                          ? 'bg-primary/20 text-primary'
                          : 'text-text-muted hover:text-text-primary dark:hover:text-dark-text-primary'
                      }`}
                    >
                      Terminal
                    </button>
                    <button
                      onClick={() => setViewMode('structured')}
                      className={`px-2 py-0.5 rounded text-xs font-medium transition-colors ${
                        viewMode === 'structured'
                          ? 'bg-primary/20 text-primary'
                          : 'text-text-muted hover:text-text-primary dark:hover:text-dark-text-primary'
                      }`}
                    >
                      Structured
                    </button>
                  </div>
                )}

                <StateBadge state={activeSession.state} />
                {(activeSession.state === 'running' || activeSession.state === 'starting') && (
                  <button
                    onClick={() => handleTerminate(activeSession.id)}
                    className="p-1 rounded text-text-muted hover:text-error transition-colors"
                    title="Terminate"
                  >
                    <StopCircle className="w-3.5 h-3.5" />
                  </button>
                )}
              </div>

              {/* Content: terminal, structured, or ACP view */}
              {activeSession.mode === 'auto' && isAcp ? (
                <AcpPanel
                  key={`acp-${activeSession.id}`}
                  sessionId={activeSession.id}
                  session={activeSession}
                  onTerminate={() => handleTerminate(activeSession.id)}
                />
              ) : activeSession.mode === 'auto' && viewMode === 'structured' ? (
                <AutoModePanel
                  key={activeSession.id}
                  sessionId={activeSession.id}
                  session={activeSession}
                  onTerminate={() => handleTerminate(activeSession.id)}
                />
              ) : (
                <div className="flex-1 min-h-0 relative">
                  <div className="absolute inset-0">
                    <XTerminal sessionId={activeSession.id} interactive={true} />
                  </div>
                </div>
              )}
            </>
          ) : (
            /* Empty state */
            <div className="flex-1 flex items-center justify-center text-text-muted dark:text-dark-text-muted">
              <div className="text-center">
                <Terminal className="w-16 h-16 mx-auto mb-4 opacity-20" />
                <p className="text-lg font-medium mb-2">No session selected</p>
                <p className="text-sm mb-4">
                  {sessions.length > 0
                    ? 'Select a session from the sidebar'
                    : 'Create a new session to get started'}
                </p>
                {sessions.length === 0 && (
                  <button
                    onClick={() => setShowNewSession(true)}
                    className="px-4 py-2 rounded-lg bg-primary text-white text-sm font-medium hover:bg-primary/90 transition-colors inline-flex items-center gap-2"
                  >
                    <Plus className="w-4 h-4" />
                    Create Session
                  </button>
                )}
              </div>
            </div>
          )}
        </div>
      </div>

      {/* New Session Modal */}
      {showNewSession && (
        <NewSessionModal
          statuses={statuses}
          onClose={() => setShowNewSession(false)}
          onCreate={handleCreateSession}
        />
      )}
    </div>
  );
}
