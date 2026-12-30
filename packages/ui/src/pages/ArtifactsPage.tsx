/**
 * ArtifactsPage
 *
 * Management page for AI-generated artifacts with filter tabs,
 * grid layout, and WS-driven refresh.
 */

import { useState, useCallback, useEffect } from 'react';
import { ArtifactCard } from '../components/ArtifactCard';
import { ArtifactDetailModal } from '../components/ArtifactDetailModal';
import { EmptyState } from '../components/EmptyState';
import { SkeletonCard } from '../components/Skeleton';
import { usePageData } from '../hooks/usePageData';
import {
  LayoutTemplate,
  Code2,
  PenTool,
  FileText,
  FormInput,
  BarChart3,
  Pin,
  Search,
  RefreshCw,
} from '../components/icons';
import { artifactsApi } from '../api/endpoints/artifacts';
import type { Artifact, ArtifactType } from '../api/endpoints/artifacts';
import { useGateway } from '../hooks/useWebSocket';

// =============================================================================
// Filter tabs
// =============================================================================

interface FilterTab {
  key: string;
  label: string;
  icon: typeof Code2;
  filter: { type?: ArtifactType; pinned?: boolean };
}

const FILTER_TABS: FilterTab[] = [
  { key: 'all', label: 'All', icon: LayoutTemplate, filter: {} },
  { key: 'html', label: 'HTML', icon: Code2, filter: { type: 'html' } },
  { key: 'svg', label: 'SVG', icon: PenTool, filter: { type: 'svg' } },
  { key: 'markdown', label: 'Markdown', icon: FileText, filter: { type: 'markdown' } },
  { key: 'form', label: 'Form', icon: FormInput, filter: { type: 'form' } },
  { key: 'chart', label: 'Chart', icon: BarChart3, filter: { type: 'chart' } },
  { key: 'pinned', label: 'Pinned', icon: Pin, filter: { pinned: true } },
];

// =============================================================================
// Component
// =============================================================================

export function ArtifactsPage() {
  const { subscribe } = useGateway();

  const [activeTab, setActiveTab] = useState('all');
  const [searchQuery, setSearchQuery] = useState('');
  const [searchInput, setSearchInput] = useState('');

  const {
    data: listData,
    isLoading,
    refetch,
    setData: setListData,
  } = usePageData(() => {
    const filter = FILTER_TABS.find((t) => t.key === activeTab)?.filter ?? {};
    return artifactsApi.list({ ...filter, search: searchQuery || undefined, limit: 50 });
  }, [activeTab, searchQuery]);
  const artifacts = listData?.artifacts ?? [];
  const total = listData?.total ?? 0;

  // WS-driven refresh (silent — no spinner flash on background updates,
  // matching the previous fetchArtifacts behavior outside dep changes)
  useEffect(() => {
    const unsub = subscribe<{ entity: string }>('data:changed', (payload) => {
      if (payload.entity === 'artifact') {
        void refetch({ silent: true });
      }
    });
    return () => {
      unsub();
    };
  }, [subscribe, refetch]);

  // Debounced search
  useEffect(() => {
    const t = setTimeout(() => setSearchQuery(searchInput), 300);
    return () => clearTimeout(t);
  }, [searchInput]);

  const handleDelete = useCallback(
    (id: string) => {
      setListData((prev) =>
        prev
          ? {
              ...prev,
              artifacts: prev.artifacts.filter((a) => a.id !== id),
              total: Math.max(0, prev.total - 1),
            }
          : prev
      );
    },
    [setListData]
  );

  const handleUpdate = useCallback(
    (updated: Artifact) => {
      setListData((prev) =>
        prev
          ? { ...prev, artifacts: prev.artifacts.map((a) => (a.id === updated.id ? updated : a)) }
          : prev
      );
    },
    [setListData]
  );

  // Single artifact detail view
  const [selectedArtifact, setSelectedArtifact] = useState<Artifact | null>(null);

  return (
    <div className="flex flex-col h-full">
      {/* Header */}
      <header className="flex flex-wrap items-center justify-between gap-3 px-4 sm:px-6 py-4 border-b border-border dark:border-dark-border">
        <div>
          <h2 className="text-lg font-semibold text-text-primary dark:text-dark-text-primary">
            Artifacts
          </h2>
          <p className="text-sm text-text-muted dark:text-dark-text-muted">
            AI-generated interactive content ({total} total)
          </p>
        </div>
        <button
          onClick={() => void refetch()}
          className="p-2 rounded-lg hover:bg-bg-tertiary dark:hover:bg-dark-bg-tertiary transition-colors"
          title="Refresh"
        >
          <RefreshCw className="w-4 h-4 text-text-muted" />
        </button>
      </header>

      <>
        {/* Filter tabs + search */}
        <div className="px-6 py-3 border-b border-border dark:border-dark-border flex flex-wrap items-center gap-3">
          <div className="flex gap-1 flex-wrap">
            {FILTER_TABS.map((tab) => {
              const Icon = tab.icon;
              const isActive = activeTab === tab.key;
              return (
                <button
                  key={tab.key}
                  onClick={() => setActiveTab(tab.key)}
                  className={`flex items-center gap-1.5 px-3 py-1.5 rounded-lg text-xs font-medium transition-colors ${
                    isActive
                      ? 'bg-primary text-white'
                      : 'text-text-secondary dark:text-dark-text-secondary hover:bg-bg-tertiary dark:hover:bg-dark-bg-tertiary'
                  }`}
                >
                  <Icon className="w-3.5 h-3.5" />
                  {tab.label}
                </button>
              );
            })}
          </div>

          <div className="relative ml-auto">
            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 w-3.5 h-3.5 text-text-muted" />
            <input
              type="text"
              placeholder="Search artifacts..."
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              className="pl-8 pr-3 py-1.5 text-xs border border-border dark:border-dark-border rounded-lg bg-bg-primary dark:bg-dark-bg-primary text-text-primary dark:text-dark-text-primary w-48 focus:outline-none focus:ring-1 focus:ring-primary"
            />
          </div>
        </div>

        {/* Content - Wider 3-column grid */}
        <div className="flex-1 overflow-y-auto p-6">
          {isLoading ? (
            <div className="grid gap-6 grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              <SkeletonCard count={8} />
            </div>
          ) : artifacts.length === 0 ? (
            <EmptyState
              icon={LayoutTemplate}
              title="No artifacts yet"
              description={
                searchQuery
                  ? 'No artifacts match your search'
                  : 'Ask the AI to create charts, dashboards, forms, or visual content'
              }
            />
          ) : (
            <div className="grid gap-6 grid-cols-1 lg:grid-cols-2 xl:grid-cols-3 2xl:grid-cols-4">
              {artifacts.map((artifact) => (
                <ArtifactCard
                  key={artifact.id}
                  artifact={artifact}
                  onDelete={handleDelete}
                  onUpdate={handleUpdate}
                  onClick={() => setSelectedArtifact(artifact)}
                />
              ))}
            </div>
          )}
        </div>

        {/* Artifact Detail Modal */}
        {selectedArtifact && (
          <ArtifactDetailModal
            artifact={selectedArtifact}
            onClose={() => setSelectedArtifact(null)}
            onDelete={handleDelete}
            onUpdate={handleUpdate}
          />
        )}
      </>
    </div>
  );
}
