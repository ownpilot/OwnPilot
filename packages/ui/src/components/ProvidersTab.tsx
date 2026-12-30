/**
 * ProvidersTab Component
 *
 * Manages AI providers - enable/disable, configure baseUrl, type overrides
 * These settings survive models.dev sync
 */

import { useState, useEffect, useCallback, useRef } from 'react';
import { useDialog } from './ConfirmDialog';
import {
  Check,
  Server,
  Edit2,
  Save,
  X,
  ExternalLink,
  Search,
  RefreshCw,
  AlertTriangle,
} from './icons';
import { useToast } from './ToastProvider';
import { providersApi } from '../api';
import { ApiError } from '../api/client';
import type { ProviderInfo, UserOverride } from '../types';
import { EmptyState } from './EmptyState';
import { safeHref } from '../utils/safe-url';

// Provider type options - must match ProviderType in configs/types.ts
const PROVIDER_TYPES = [
  { value: 'openai-compatible', label: 'OpenAI Compatible (Most Providers)' },
  { value: 'openai', label: 'OpenAI (Native)' },
  { value: 'anthropic', label: 'Anthropic (Native)' },
  { value: 'google', label: 'Google Gemini (Native)' },
];

type ProviderWrite = 'save' | 'reset' | 'toggle';

export function ProvidersTab() {
  const { confirm } = useDialog();
  const toast = useToast();
  const [providers, setProviders] = useState<ProviderInfo[]>([]);
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [searchQuery, setSearchQuery] = useState('');
  const [filterConfigured, setFilterConfigured] = useState<'all' | 'configured' | 'unconfigured'>(
    'all'
  );

  // Edit modal state
  const [editingProvider, setEditingProvider] = useState<string | null>(null);
  const [editForm, setEditForm] = useState<{
    baseUrl: string;
    providerType: string;
    isEnabled: boolean;
    notes: string;
    billingType?: 'pay-per-use' | 'subscription' | 'free';
    subscriptionCostUsd?: number;
    subscriptionPlan?: string;
  }>({
    baseUrl: '',
    providerType: '',
    isEnabled: true,
    notes: '',
    billingType: 'pay-per-use',
  });
  const mountedRef = useRef(false);
  const listRequestRef = useRef(0);
  const editorSessionRef = useRef(0);
  const pendingEditorRef = useRef<{ providerId: string; session: number } | null>(null);
  const editRevisionRef = useRef(0);
  const pendingWritesRef = useRef(new Map<string, ProviderWrite>());
  const [pendingWrites, setPendingWrites] = useState<ReadonlyMap<string, ProviderWrite>>(new Map());
  const saving = editingProvider !== null && pendingWrites.has(editingProvider);

  const updateEditForm = (update: (form: typeof editForm) => typeof editForm) => {
    editRevisionRef.current++;
    setEditForm(update);
  };
  const closeEditor = () => {
    editorSessionRef.current++;
    pendingEditorRef.current = null;
    setEditingProvider(null);
  };
  const ownsEditor = (session: number) =>
    mountedRef.current && editorSessionRef.current === session;
  const beginWrite = (providerId: string, kind: ProviderWrite = 'save') => {
    if (pendingWritesRef.current.has(providerId)) return false;
    pendingWritesRef.current.set(providerId, kind);
    setPendingWrites(new Map(pendingWritesRef.current));
    return true;
  };
  const finishWrite = (providerId: string) => {
    pendingWritesRef.current.delete(providerId);
    if (mountedRef.current) setPendingWrites(new Map(pendingWritesRef.current));
  };

  const fetchProviders = useCallback(async () => {
    if (!mountedRef.current) return;
    const request = ++listRequestRef.current;
    const isCurrent = () => mountedRef.current && listRequestRef.current === request;
    try {
      setIsLoading(true);
      setError(null);
      const { providers: list } = await providersApi.list();
      if (isCurrent()) setProviders(list as ProviderInfo[]);
    } catch {
      if (isCurrent()) setError('Failed to load providers');
    } finally {
      if (isCurrent()) setIsLoading(false);
    }
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    fetchProviders();
    return () => {
      mountedRef.current = false;
      listRequestRef.current++;
      editorSessionRef.current++;
      pendingEditorRef.current = null;
    };
  }, [fetchProviders]);

  const handleToggle = async (providerId: string, enabled: boolean) => {
    if (!beginWrite(providerId, 'toggle')) return;
    if (pendingEditorRef.current?.providerId === providerId) {
      editorSessionRef.current++;
      pendingEditorRef.current = null;
    }
    try {
      await providersApi.toggle(providerId, enabled);
      if (!mountedRef.current) return;
      // Update local state
      setProviders((prev) =>
        prev.map((p) => (p.id === providerId ? { ...p, isEnabled: enabled, hasOverride: true } : p))
      );
      // This newer read also invalidates any pre-toggle list snapshot.
      await fetchProviders();
      if (mountedRef.current) toast.success(enabled ? 'Provider enabled' : 'Provider disabled');
    } catch {
      if (mountedRef.current) toast.error('Failed to toggle provider');
    } finally {
      finishWrite(providerId);
    }
  };

  const handleEdit = async (providerId: string) => {
    if (pendingWritesRef.current.get(providerId) === 'toggle') return;
    const session = ++editorSessionRef.current;
    pendingEditorRef.current = { providerId, session };
    // Fetch current config
    try {
      const data = await providersApi.getConfig(providerId);
      if (!ownsEditor(session)) return;
      const override: UserOverride = data.userOverride || ({} as UserOverride);
      const baseConfig = data.baseConfig || {};
      editRevisionRef.current = 0;
      setEditForm({
        baseUrl: override.baseUrl || (baseConfig as Record<string, string>).baseUrl || '',
        providerType: override.providerType || (baseConfig as Record<string, string>).type || '',
        isEnabled: override.isEnabled !== false,
        notes: override.notes || '',
        billingType: override.billingType ?? 'pay-per-use',
        subscriptionCostUsd: override.subscriptionCostUsd,
        subscriptionPlan: override.subscriptionPlan,
      });
      setEditingProvider(providerId);
    } catch {
      if (ownsEditor(session)) toast.error('Failed to load provider config');
    } finally {
      if (pendingEditorRef.current?.session === session) pendingEditorRef.current = null;
    }
  };

  const handleSaveEdit = async () => {
    const providerId = editingProvider;
    if (!providerId || !beginWrite(providerId)) return;
    const session = editorSessionRef.current;
    const revision = editRevisionRef.current;
    try {
      // Cleared text fields are sent as '' rather than omitted: the server only
      // overwrites fields present in the body (COALESCE), so an omitted field
      // would silently keep its old value.
      await providersApi.updateConfig(providerId, {
        baseUrl: editForm.baseUrl,
        providerType: editForm.providerType || undefined,
        isEnabled: editForm.isEnabled,
        notes: editForm.notes,
        billingType: editForm.billingType,
        subscriptionCostUsd:
          editForm.billingType === 'subscription'
            ? (editForm.subscriptionCostUsd ?? null)
            : undefined,
        subscriptionPlan:
          editForm.billingType === 'subscription' ? (editForm.subscriptionPlan ?? '') : undefined,
      });
      if (!mountedRef.current) return;
      // Refresh providers
      await fetchProviders();
      if (!mountedRef.current) return;
      const newerEdits = ownsEditor(session) && editRevisionRef.current !== revision;
      if (ownsEditor(session) && !newerEdits) closeEditor();
      toast.success(
        newerEdits
          ? 'Provider config saved; newer edits are still unsaved'
          : 'Provider config saved'
      );
    } catch (err) {
      // The server says what is wrong with an address.
      const reason = err instanceof ApiError && err.status === 400 ? `: ${err.message}` : '';
      if (mountedRef.current) toast.error(`Failed to save provider config${reason}`);
    } finally {
      finishWrite(providerId);
    }
  };

  const handleResetOverride = async (providerId: string) => {
    if (pendingWritesRef.current.has(providerId)) return;
    const session = editorSessionRef.current;
    if (!(await confirm({ message: 'Reset this provider to default settings?' }))) return;
    if (!ownsEditor(session) || !beginWrite(providerId, 'reset')) return;
    const revision = editRevisionRef.current;
    try {
      await providersApi.resetConfig(providerId);
      if (!mountedRef.current) return;
      await fetchProviders();
      if (!mountedRef.current) return;
      const newerEdits = ownsEditor(session) && editRevisionRef.current !== revision;
      if (ownsEditor(session) && !newerEdits) closeEditor();
      toast.success(
        newerEdits
          ? 'Provider reset to default; newer edits are still unsaved'
          : 'Provider reset to default'
      );
    } catch {
      if (mountedRef.current) toast.error('Failed to reset provider config');
    } finally {
      finishWrite(providerId);
    }
  };

  // Filter and search providers
  const filteredProviders = providers.filter((p) => {
    // Search filter
    if (searchQuery) {
      const query = searchQuery.toLowerCase();
      if (!p.id.toLowerCase().includes(query) && !p.name.toLowerCase().includes(query)) {
        return false;
      }
    }
    // Configured filter
    if (filterConfigured === 'configured' && !p.isConfigured) return false;
    if (filterConfigured === 'unconfigured' && p.isConfigured) return false;
    return true;
  });

  // Group by configured status
  const configuredProviders = filteredProviders.filter((p) => p.isConfigured);
  const unconfiguredProviders = filteredProviders.filter((p) => !p.isConfigured);

  const renderProviderCard = (provider: ProviderInfo) => {
    const isDisabled = !provider.isEnabled;
    const isLocal = provider.type === 'local';
    const docsHref = safeHref(provider.docsUrl);

    return (
      <div
        key={provider.id}
        className={`p-4 rounded-lg border transition-all ${
          isDisabled
            ? 'border-gray-300 dark:border-gray-700 bg-gray-100 dark:bg-gray-800/50 opacity-60'
            : provider.isConfigured
              ? 'border-green-500/30 bg-green-50 dark:bg-green-900/10'
              : 'border-gray-200 dark:border-gray-700 bg-white dark:bg-gray-800'
        }`}
      >
        <div className="flex items-start justify-between gap-4">
          <div className="flex-1 min-w-0">
            <div className="flex items-center gap-2 mb-1">
              <span
                className="w-3 h-3 rounded-full flex-shrink-0"
                style={{ backgroundColor: provider.color || '#666' }}
              />
              <h4 className="font-medium text-gray-900 dark:text-white truncate">
                {provider.name}
              </h4>
              {provider.isConfigured && (
                <span className="flex items-center gap-1 text-xs text-green-600 dark:text-green-400">
                  <Check className="w-3 h-3" />
                  API Key
                </span>
              )}
              {provider.hasOverride && (
                <span className="text-xs px-1.5 py-0.5 bg-blue-100 dark:bg-blue-900/30 text-blue-700 dark:text-blue-300 rounded">
                  Override
                </span>
              )}
              {provider.billingType === 'subscription' && (
                <span className="text-xs px-1.5 py-0.5 bg-violet-100 dark:bg-violet-900/30 text-violet-700 dark:text-violet-300 rounded">
                  Subscription
                  {provider.subscriptionCostUsd ? ` $${provider.subscriptionCostUsd}/mo` : ''}
                </span>
              )}
              {provider.billingType === 'free' && (
                <span className="text-xs px-1.5 py-0.5 bg-emerald-100 dark:bg-emerald-900/30 text-emerald-700 dark:text-emerald-300 rounded">
                  Free
                </span>
              )}
            </div>

            <div className="text-xs text-gray-500 dark:text-gray-400 space-y-1">
              <p className="flex items-center gap-1">
                <Server className="w-3 h-3" />
                <span className="font-mono">{provider.type}</span>
              </p>
              {provider.baseUrl && (
                <p className="font-mono truncate" title={provider.baseUrl}>
                  {provider.baseUrl}
                </p>
              )}
              <p className="flex items-center gap-2">
                <span>{provider.modelCount} models</span>
                {provider.features.vision && <span className="text-purple-500">👁 Vision</span>}
                {provider.features.toolUse && <span className="text-blue-500">🔧 Tools</span>}
              </p>
            </div>
          </div>

          <div className="flex items-center gap-2">
            {/* Local providers (Ollama, LM Studio, ...) are not served by the /providers/:id
                routes; they are toggled and edited on the AI Models page. */}
            {isLocal && (
              <span className="text-xs text-gray-500 dark:text-gray-400">Managed in AI Models</span>
            )}

            {/* Enable/Disable toggle */}
            {!isLocal && (
              <button
                onClick={() => handleToggle(provider.id, !provider.isEnabled)}
                disabled={pendingWrites.has(provider.id)}
                role="switch"
                aria-checked={provider.isEnabled}
                aria-busy={pendingWrites.has(provider.id)}
                className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                  provider.isEnabled ? 'bg-green-500' : 'bg-gray-300 dark:bg-gray-600'
                }`}
                title={
                  provider.isEnabled ? 'Enabled - Click to disable' : 'Disabled - Click to enable'
                }
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    provider.isEnabled ? 'translate-x-6' : 'translate-x-1'
                  }`}
                />
              </button>
            )}

            {/* Edit button */}
            {!isLocal && (
              <button
                onClick={() => handleEdit(provider.id)}
                disabled={pendingWrites.get(provider.id) === 'toggle'}
                className="p-1.5 text-gray-500 hover:text-blue-500 hover:bg-blue-50 dark:hover:bg-blue-900/20 rounded transition-colors disabled:opacity-50 disabled:cursor-wait"
                title="Edit provider settings"
              >
                <Edit2 className="w-4 h-4" />
              </button>
            )}

            {/* Docs link */}
            {docsHref && (
              <a
                href={docsHref}
                target="_blank"
                rel="noopener noreferrer"
                className="p-1.5 text-gray-500 hover:text-primary hover:bg-primary/10 rounded transition-colors"
                title="View documentation"
              >
                <ExternalLink className="w-4 h-4" />
              </a>
            )}
          </div>
        </div>
      </div>
    );
  };

  if (isLoading && providers.length === 0) {
    return (
      <div className="flex flex-col items-center justify-center h-64 gap-3">
        <div className="w-8 h-8 border-2 border-primary/30 border-t-primary rounded-full animate-spin" />
        <p className="text-sm text-text-muted dark:text-dark-text-muted">Loading providers...</p>
      </div>
    );
  }

  if (error && providers.length === 0) {
    return (
      <EmptyState
        icon={AlertTriangle}
        title="Failed to load providers"
        description={error}
        variant="card"
        action={{ label: 'Try Again', onClick: fetchProviders, icon: RefreshCw }}
      />
    );
  }

  return (
    <div className="space-y-6">
      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center gap-3 rounded-lg border border-warning/30 bg-warning/10 p-4"
        >
          <AlertTriangle className="h-5 w-5 shrink-0 text-warning" />
          <p className="flex-1 text-sm text-text-primary dark:text-dark-text-primary">
            {error}. Showing previously loaded data.
          </p>
          <button
            onClick={fetchProviders}
            disabled={isLoading}
            className="rounded-lg px-3 py-2 text-sm font-medium text-primary hover:bg-primary/10 disabled:opacity-50"
          >
            Try Again
          </button>
        </div>
      )}
      {isLoading && (
        <p role="status" className="text-sm text-text-muted dark:text-dark-text-muted">
          Refreshing providers...
        </p>
      )}
      {/* Header */}
      <div>
        <h3 className="text-lg font-semibold text-gray-900 dark:text-white">AI Providers</h3>
        <p className="text-sm text-gray-500 dark:text-gray-400">
          Configure provider settings like endpoint URLs and types. These settings survive
          models.dev sync.
        </p>
      </div>

      {/* Search and filters */}
      <div className="flex flex-col sm:flex-row gap-4">
        <div className="relative flex-1">
          <Search className="absolute left-3 top-1/2 -translate-y-1/2 w-4 h-4 text-gray-400" />
          <input
            type="text"
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            placeholder="Search providers..."
            className="w-full pl-10 pr-4 py-2 bg-white dark:bg-gray-800 border border-gray-200 dark:border-gray-700 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/50"
          />
        </div>
        <div className="flex gap-2">
          {(['all', 'configured', 'unconfigured'] as const).map((filter) => (
            <button
              key={filter}
              onClick={() => setFilterConfigured(filter)}
              className={`px-3 py-2 text-sm rounded-lg capitalize transition-colors ${
                filterConfigured === filter
                  ? 'bg-primary text-white'
                  : 'bg-gray-100 dark:bg-gray-800 text-gray-600 dark:text-gray-400 hover:bg-gray-200 dark:hover:bg-gray-700'
              }`}
            >
              {filter}
            </button>
          ))}
        </div>
      </div>

      {/* Stats */}
      <div className="grid grid-cols-3 gap-4">
        <div className="p-4 bg-gray-50 dark:bg-gray-800 rounded-lg">
          <p className="text-2xl font-bold text-gray-900 dark:text-white">{providers.length}</p>
          <p className="text-sm text-gray-500">Total Providers</p>
        </div>
        <div className="p-4 bg-green-50 dark:bg-green-900/20 rounded-lg">
          <p className="text-2xl font-bold text-green-600 dark:text-green-400">
            {providers.filter((p) => p.isConfigured).length}
          </p>
          <p className="text-sm text-gray-500">Configured</p>
        </div>
        <div className="p-4 bg-blue-50 dark:bg-blue-900/20 rounded-lg">
          <p className="text-2xl font-bold text-blue-600 dark:text-blue-400">
            {providers.filter((p) => p.hasOverride).length}
          </p>
          <p className="text-sm text-gray-500">With Overrides</p>
        </div>
      </div>

      {/* Configured providers */}
      {configuredProviders.length > 0 && (
        <section>
          <h4 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-3">
            Configured Providers ({configuredProviders.length})
          </h4>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {configuredProviders.map(renderProviderCard)}
          </div>
        </section>
      )}

      {/* Unconfigured providers */}
      {unconfiguredProviders.length > 0 && filterConfigured !== 'configured' && (
        <section>
          <h4 className="text-sm font-medium text-gray-700 dark:text-gray-300 mb-3">
            Other Providers ({unconfiguredProviders.length})
          </h4>
          <div className="grid grid-cols-1 gap-3 md:grid-cols-2">
            {unconfiguredProviders.map(renderProviderCard)}
          </div>
        </section>
      )}

      {filteredProviders.length === 0 && (
        <div className="text-center py-12 text-gray-500">No providers match your search.</div>
      )}

      {/* Edit Modal */}
      {editingProvider && (
        <div
          className="fixed inset-0 bg-black/50 flex items-center justify-center z-50"
          onClick={closeEditor}
        >
          <div
            className="bg-white dark:bg-gray-800 rounded-xl shadow-xl max-w-lg w-full mx-4 max-h-[90vh] overflow-y-auto"
            onClick={(e) => e.stopPropagation()}
          >
            <div className="p-6">
              <div className="flex items-center justify-between mb-4">
                <h3 className="text-lg font-semibold text-gray-900 dark:text-white">
                  Edit Provider: {providers.find((p) => p.id === editingProvider)?.name}
                </h3>
                <button
                  onClick={closeEditor}
                  className="p-1 text-gray-500 hover:text-gray-700 dark:hover:text-gray-300"
                >
                  <X className="w-5 h-5" />
                </button>
              </div>

              <div className="space-y-4">
                {/* Provider Type */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    Provider Type
                  </label>
                  <select
                    value={editForm.providerType}
                    onChange={(e) =>
                      updateEditForm((f) => ({ ...f, providerType: e.target.value }))
                    }
                    className="w-full px-3 py-2 bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/50"
                  >
                    {PROVIDER_TYPES.map((type) => (
                      <option key={type.value} value={type.value}>
                        {type.label}
                      </option>
                    ))}
                  </select>
                  <p className="mt-1 text-xs text-gray-500">
                    Determines which API client is used for requests
                  </p>
                </div>

                {/* Base URL */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    Base URL
                  </label>
                  <input
                    type="text"
                    value={editForm.baseUrl}
                    onChange={(e) => updateEditForm((f) => ({ ...f, baseUrl: e.target.value }))}
                    placeholder="https://api.example.com/v1"
                    className="w-full px-3 py-2 bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg font-mono text-sm focus:outline-none focus:ring-2 focus:ring-primary/50"
                  />
                  <p className="mt-1 text-xs text-gray-500">
                    API endpoint for this provider (leave empty to use default)
                  </p>
                </div>

                {/* Enabled toggle */}
                <div className="flex items-center justify-between">
                  <div>
                    <label className="text-sm font-medium text-gray-700 dark:text-gray-300">
                      Enabled
                    </label>
                    <p className="text-xs text-gray-500">
                      Disabled providers won&apos;t appear in model selection
                    </p>
                  </div>
                  <button
                    onClick={() => updateEditForm((f) => ({ ...f, isEnabled: !f.isEnabled }))}
                    className={`relative inline-flex h-6 w-11 items-center rounded-full transition-colors ${
                      editForm.isEnabled ? 'bg-green-500' : 'bg-gray-300 dark:bg-gray-600'
                    }`}
                  >
                    <span
                      className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                        editForm.isEnabled ? 'translate-x-6' : 'translate-x-1'
                      }`}
                    />
                  </button>
                </div>

                {/* Notes */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    Notes
                  </label>
                  <textarea
                    value={editForm.notes}
                    onChange={(e) => updateEditForm((f) => ({ ...f, notes: e.target.value }))}
                    placeholder="Optional notes about this configuration..."
                    rows={2}
                    className="w-full px-3 py-2 bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/50"
                  />
                </div>

                {/* Billing Type */}
                <div>
                  <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                    Billing Type
                  </label>
                  <select
                    value={editForm.billingType ?? 'pay-per-use'}
                    onChange={(e) =>
                      updateEditForm((f) => ({ ...f, billingType: e.target.value as never }))
                    }
                    className="w-full px-3 py-2 bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/50"
                  >
                    <option value="pay-per-use">Pay-per-use (API)</option>
                    <option value="subscription">Subscription (flat monthly fee)</option>
                    <option value="free">Free (local / free tier)</option>
                  </select>
                  <p className="mt-1 text-xs text-gray-500">
                    Pay-per-use: billed per token. Subscription: fixed monthly fee, no per-token
                    cost. Free: no cost.
                  </p>
                </div>

                {/* Subscription details (only if subscription) */}
                {editForm.billingType === 'subscription' && (
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                        Monthly Cost (USD)
                      </label>
                      <input
                        type="number"
                        step="0.01"
                        min="0"
                        value={editForm.subscriptionCostUsd ?? ''}
                        onChange={(e) =>
                          updateEditForm((f) => ({
                            ...f,
                            subscriptionCostUsd: e.target.value
                              ? parseFloat(e.target.value)
                              : undefined,
                          }))
                        }
                        placeholder="e.g. 20.00"
                        className="w-full px-3 py-2 bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/50"
                      />
                    </div>
                    <div>
                      <label className="block text-sm font-medium text-gray-700 dark:text-gray-300 mb-1">
                        Plan Name
                      </label>
                      <input
                        type="text"
                        value={editForm.subscriptionPlan ?? ''}
                        onChange={(e) =>
                          updateEditForm((f) => ({
                            ...f,
                            subscriptionPlan: e.target.value || undefined,
                          }))
                        }
                        placeholder="e.g. ChatGPT Plus"
                        className="w-full px-3 py-2 bg-white dark:bg-gray-700 border border-gray-200 dark:border-gray-600 rounded-lg text-sm focus:outline-none focus:ring-2 focus:ring-primary/50"
                      />
                    </div>
                  </div>
                )}
              </div>

              {/* Actions */}
              <div className="flex items-center justify-between mt-6 pt-4 border-t border-gray-200 dark:border-gray-700">
                <button
                  onClick={() => handleResetOverride(editingProvider)}
                  disabled={saving}
                  className="text-sm text-red-600 hover:text-red-700 dark:text-red-400 disabled:opacity-50"
                >
                  Reset to Default
                </button>
                <div className="flex gap-2">
                  <button
                    onClick={closeEditor}
                    className="px-4 py-2 text-sm text-gray-600 dark:text-gray-400 hover:bg-gray-100 dark:hover:bg-gray-700 rounded-lg transition-colors"
                  >
                    Cancel
                  </button>
                  <button
                    onClick={handleSaveEdit}
                    disabled={saving}
                    className="flex items-center gap-2 px-4 py-2 text-sm bg-primary text-white rounded-lg hover:bg-primary-dark disabled:opacity-50 transition-colors"
                  >
                    <Save className="w-4 h-4" />
                    {saving ? 'Saving...' : 'Save Changes'}
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
