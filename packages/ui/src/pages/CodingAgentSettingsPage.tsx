/**
 * Coding Agent Settings Page
 *
 * Provider configuration: install status, API keys, version info,
 * test connectivity. Per-provider permissions, skills, budgets.
 * Accessible at /settings/coding-agents.
 */

import { useState, useCallback, useMemo } from 'react';
import { useNavigate } from 'react-router';
import { useToast } from '../components/ToastProvider';
import { usePageData } from '../hooks/usePageData';
import { RefreshCw, Terminal, Shield, Puzzle, DollarSign, Lock } from '../components/icons';
import { codingAgentsApi } from '../api';
import type { CodingAgentStatus, CodingAgentTestResult } from '../api/endpoints/coding-agents';
import {
  ProvidersTab,
  PermissionsTab,
  SkillsTab,
  BudgetTab,
  SecurityTab,
} from './coding-agent-settings-tabs';

type SettingsTab = 'providers' | 'permissions' | 'skills' | 'budget' | 'security';

export function CodingAgentSettingsPage() {
  const toast = useToast();
  const navigate = useNavigate();
  const [activeTab, setActiveTab] = useState<SettingsTab>('providers');

  const [testingProvider, setTestingProvider] = useState<string | null>(null);
  const [testResults, setTestResults] = useState<Record<string, CodingAgentTestResult>>({});

  const {
    data: statusesData,
    isLoading,
    refetch: fetchStatuses,
  } = usePageData<CodingAgentStatus[]>(() => codingAgentsApi.status(), [], {
    onError: (err) =>
      toast.error(err instanceof Error ? err.message : 'Failed to load provider status'),
  });
  const statuses = statusesData ?? [];

  const handleTest = useCallback(
    async (provider: string) => {
      setTestingProvider(provider);
      setTestResults((prev) => {
        const next = { ...prev };
        delete next[provider];
        return next;
      });
      try {
        const result = await codingAgentsApi.test(provider);
        setTestResults((prev) => ({ ...prev, [provider]: result }));
        if (result.available) {
          toast.success(
            result.acp ? `${provider} ACP connected` : `${provider} installation detected`
          );
        } else {
          toast.warning(`${provider} test failed — check installation`);
        }
      } catch (err) {
        toast.error(err instanceof Error ? err.message : 'Test failed');
      } finally {
        setTestingProvider(null);
      }
    },
    [toast]
  );

  const installedCount = statuses.filter((s) => s.installed).length;
  // Stable across re-renders (e.g. every toast re-renders this page): SkillsTab
  // reloads all skill attachments whenever this array's identity changes.
  const providerNames = useMemo(() => (statusesData ?? []).map((s) => s.provider), [statusesData]);

  const tabs: {
    id: SettingsTab;
    label: string;
    icon: React.ComponentType<{ className?: string }>;
  }[] = [
    { id: 'providers', label: 'Providers', icon: Terminal },
    { id: 'permissions', label: 'Permissions', icon: Shield },
    { id: 'skills', label: 'Skills', icon: Puzzle },
    { id: 'budget', label: 'Budget', icon: DollarSign },
    { id: 'security', label: 'Security', icon: Lock },
  ];

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-2 px-3 sm:px-6 py-3 border-b border-border dark:border-dark-border">
        <div>
          <h2 className="text-lg font-semibold text-text-primary dark:text-dark-text-primary">
            Coding Agent Settings
          </h2>
          <p className="text-sm text-text-muted dark:text-dark-text-muted">
            {installedCount} of {statuses.length} providers installed
          </p>
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => void fetchStatuses()}
            disabled={isLoading}
            className="p-2 rounded-lg text-text-muted dark:text-dark-text-muted hover:bg-bg-tertiary dark:hover:bg-dark-bg-tertiary transition-colors disabled:opacity-50"
            title="Refresh"
          >
            <RefreshCw className={`w-4 h-4 ${isLoading ? 'animate-spin' : ''}`} />
          </button>
          <button
            onClick={() => navigate('/coding-agents')}
            className="px-3 py-1.5 rounded-lg bg-primary text-white text-sm font-medium hover:bg-primary/90 transition-colors inline-flex items-center gap-1.5"
          >
            <Terminal className="w-4 h-4" />
            Open Sessions
          </button>
        </div>
      </header>

      {/* Tabs */}
      <div className="flex flex-wrap border-b border-border dark:border-dark-border px-2 sm:px-6">
        {tabs.map((tab) => (
          <button
            key={tab.id}
            onClick={() => setActiveTab(tab.id)}
            className={`flex items-center justify-center gap-1.5 px-2 sm:px-4 py-2.5 text-xs sm:text-sm font-medium border-b-2 transition-colors -mb-px ${
              activeTab === tab.id
                ? 'border-primary text-primary'
                : 'border-transparent text-text-muted dark:text-dark-text-muted hover:text-text-secondary dark:hover:text-dark-text-secondary hover:border-border dark:hover:border-dark-border'
            }`}
          >
            <tab.icon className="hidden sm:block w-3.5 h-3.5" />
            {tab.label}
          </button>
        ))}
      </div>

      {/* Tab Content */}
      <div className="flex-1 min-h-0 overflow-y-auto">
        <div className="p-3 sm:p-6 max-w-3xl mx-auto w-full space-y-6">
          {activeTab === 'providers' && (
            <ProvidersTab
              statuses={statuses}
              testResults={testResults}
              testingProvider={testingProvider}
              isLoading={isLoading}
              onTest={handleTest}
              onChanged={fetchStatuses}
            />
          )}
          {activeTab === 'permissions' && <PermissionsTab providers={providerNames} />}
          {activeTab === 'skills' && <SkillsTab providers={providerNames} />}
          {activeTab === 'budget' && <BudgetTab providers={providerNames} />}
          {activeTab === 'security' && <SecurityTab />}
        </div>
      </div>
    </div>
  );
}
