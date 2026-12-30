/** One profile with an identity. Route: /agents/profiles/:id */

import { useState, useEffect, useCallback } from 'react';
import { useParams, useNavigate, Navigate } from 'react-router';
import { soulsApi } from '../../api/endpoints/souls';
import { clawsApi, type ClawConfig } from '../../api/endpoints/claws';
import { agentsApi } from '../../api/endpoints/agents';
import type { AgentSoul } from '../../api/endpoints/souls';
import type { AgentDetail } from '../../types';
import { ChevronLeft, AlertCircle, Trash2 } from '../../components/icons';
import { LoadingSpinner } from '../../components/LoadingSpinner';
import { useToast } from '../../components/ToastProvider';
import { useDialog } from '../../components/ConfirmDialog';
import { SoulEditor } from './components/SoulEditor';
import type { ProfileTab } from './types';
import type { Tool } from './components/ToolSelector';
import { OverviewTab, ToolsTab, TabContent } from './profile-tabs';

export function AgentProfilePage() {
  const { id } = useParams<{ id: string }>();
  const navigate = useNavigate();
  const toast = useToast();
  const { confirm } = useDialog();
  const [activeTab, setActiveTab] = useState<ProfileTab>('overview');
  const [isLoading, setIsLoading] = useState(true);
  const [fetchError, setFetchError] = useState<string | null>(null);

  // Agent data
  const [soul, setSoul] = useState<AgentSoul | null>(null);
  const [agentData, setAgentData] = useState<AgentDetail | null>(null);
  const [claws, setClaws] = useState<ClawConfig[]>([]);

  // Derived
  const name = soul?.identity.name ?? 'Unknown';
  const emoji = soul?.identity.emoji ?? '🤖';
  const role = soul?.identity.role ?? 'Agent';

  // Data loading
  const fetchData = useCallback(async () => {
    if (!id) return;
    setFetchError(null);
    try {
      let soulData: AgentSoul | null = null;

      try {
        soulData = await soulsApi.get(id);
      } catch {
        // Not found
      }

      if (!soulData) {
        setFetchError('Agent not found. It may have been deleted.');
        setIsLoading(false);
        return;
      }

      setSoul(soulData);

      const identity = soulData.id;
      const [allClaws, agentInfo] = await Promise.all([
        clawsApi.list(100).catch(() => null),
        agentsApi.get(id).catch(() => null),
      ]);
      if (allClaws) setClaws(allClaws.claws.filter((claw) => claw.soulId === identity));
      if (agentInfo) {
        setAgentData(agentInfo);
      }
    } catch (err) {
      setFetchError(err instanceof Error ? err.message : 'An unexpected error occurred.');
    } finally {
      setIsLoading(false);
    }
  }, [id]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // Actions
  const handleDelete = useCallback(async () => {
    if (!id) return;
    if (
      !(await confirm({
        message: `Remove the identity of "${name}"? Its chat profile will remain.`,
        variant: 'danger',
      }))
    )
      return;
    try {
      await soulsApi.delete(id);
      toast.success('Identity removed');
      navigate('/agents/profiles/scheduled');
    } catch (failure) {
      toast.error(failure instanceof Error ? failure.message : 'Failed to remove the identity');
    }
  }, [id, name, confirm, toast, navigate]);

  // Tools state
  const [tools, setTools] = useState<Tool[]>([]);
  const [allowedTools, setAllowedTools] = useState<string[]>([]);
  const [blockedTools, setBlockedTools] = useState<string[]>([]);
  const [isToolsLoading, setIsToolsLoading] = useState(false);

  // Load tools when on tools tab
  useEffect(() => {
    if (activeTab === 'tools' && id) {
      setIsToolsLoading(true);
      soulsApi
        .getTools(id)
        .then((data) => {
          setTools(data.tools);
          setAllowedTools(data.allowed);
          setBlockedTools(data.blocked);
        })
        .catch(() => toast.error('Failed to load tools'))
        .finally(() => setIsToolsLoading(false));
    }
  }, [activeTab, id, toast]);

  const handleToolsChange = useCallback(
    async (allowed: string[], blocked: string[]) => {
      if (!id) return;
      try {
        await soulsApi.updateTools(id, { allowed, blocked });
        setAllowedTools(allowed);
        setBlockedTools(blocked);
        toast.success('Tool permissions updated');
      } catch {
        toast.error('Failed to update tools');
      }
    },
    [id, toast]
  );

  const profileTabs: { key: ProfileTab; label: string }[] = [
    { key: 'overview', label: 'Overview' },
    { key: 'soul', label: 'Identity' },
    { key: 'tools', label: 'Tools' },
  ];

  if (!id) return <Navigate to="/autonomous" replace />;

  if (isLoading) return <LoadingSpinner message="Loading agent..." />;

  if (!soul) {
    return (
      <div className="flex-1 flex items-center justify-center p-6 text-center">
        {fetchError ? (
          <>
            <AlertCircle className="w-12 h-12 text-danger mx-auto mb-3" />
            <p className="text-text-primary dark:text-dark-text-primary font-medium">
              Failed to load agent
            </p>
            <p className="text-sm text-text-muted dark:text-dark-text-muted mt-1">{fetchError}</p>
            <button
              onClick={fetchData}
              className="mt-4 px-4 py-2 text-sm bg-primary hover:bg-primary-dark text-white rounded-lg transition-colors mx-auto"
            >
              Retry
            </button>
          </>
        ) : (
          <>
            <p className="text-text-muted dark:text-dark-text-muted">Agent not found.</p>
            <button
              onClick={() => navigate('/agents/profiles/scheduled')}
              className="mt-4 flex items-center gap-1 text-sm text-primary hover:text-primary-dark transition-colors mx-auto"
            >
              <ChevronLeft className="w-4 h-4" />
              Back to hub
            </button>
          </>
        )}
      </div>
    );
  }

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-border dark:border-dark-border">
        <div className="flex items-center gap-4">
          <button
            onClick={() => navigate('/agents/profiles/scheduled')}
            aria-label="Back to hub"
            className="p-1.5 text-text-muted hover:text-text-primary dark:hover:text-dark-text-primary"
          >
            <ChevronLeft className="w-5 h-5" />
          </button>
          <span className="text-3xl">{emoji}</span>
          <div>
            <h2 className="text-lg font-semibold text-text-primary dark:text-dark-text-primary flex items-center gap-3">
              {name}
            </h2>
            <p className="text-sm text-text-muted dark:text-dark-text-muted">{role}</p>
          </div>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={handleDelete}
            className="flex items-center gap-1.5 px-3 py-1.5 text-sm border border-danger text-danger rounded-lg hover:bg-danger/10 transition-colors"
          >
            <Trash2 className="w-4 h-4" /> Remove identity
          </button>
        </div>
      </header>

      {/* Tab bar */}
      <div className="flex overflow-x-auto overflow-y-hidden whitespace-nowrap border-b border-border dark:border-dark-border px-4 sm:px-6">
        {profileTabs.map((tab) => (
          <button
            key={tab.key}
            onClick={() => setActiveTab(tab.key)}
            className={`flex items-center gap-1.5 px-4 py-2.5 text-sm font-medium border-b-2 transition-colors -mb-px ${
              activeTab === tab.key
                ? 'border-primary text-primary'
                : 'border-transparent text-text-muted dark:text-dark-text-muted hover:text-text-secondary dark:hover:text-dark-text-secondary hover:border-border dark:hover:border-dark-border'
            }`}
          >
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab content */}
      <div className="flex-1 min-h-0 overflow-y-auto p-6">
        {activeTab === 'overview' && (
          <TabContent>
            <OverviewTab soul={soul} agentData={agentData} claws={claws} onUpdate={fetchData} />
          </TabContent>
        )}

        {activeTab === 'soul' && id && (
          <TabContent>
            <SoulEditor
              agentId={id}
              onSaved={(updated) => {
                setSoul(updated);
                void fetchData();
              }}
            />
          </TabContent>
        )}

        {activeTab === 'tools' && id && (
          <TabContent>
            <ToolsTab
              tools={tools}
              allowedTools={allowedTools}
              blockedTools={blockedTools}
              isLoading={isToolsLoading}
              onChange={handleToolsChange}
            />
          </TabContent>
        )}
      </div>
    </div>
  );
}
