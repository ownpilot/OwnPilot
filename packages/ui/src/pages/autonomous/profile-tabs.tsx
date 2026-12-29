/** The tabs of a profile with an identity. */

import { useState, useEffect } from 'react';
import { Link } from 'react-router';
import { soulsApi } from '../../api/endpoints/souls';
import type { AgentSoul } from '../../api/endpoints/souls';
import type { ClawConfig } from '../../api/endpoints/claws';
import type { AgentDetail } from '../../types';
import { providersApi } from '../../api/endpoints/providers';
import { Check, Cpu, Settings2, X } from '../../components/icons';
import { LoadingSpinner } from '../../components/LoadingSpinner';
import { useToast } from '../../components/ToastProvider';
import { ToolSelector } from './components/ToolSelector';
import type { Tool } from './components/ToolSelector';

// =============================================================================
// Shared helpers
// =============================================================================

function InfoRow({ label, value }: { label: string; value: string }) {
  return (
    <>
      <span className="text-text-muted dark:text-dark-text-muted">{label}</span>
      <span className="text-text-primary dark:text-dark-text-primary">{value}</span>
    </>
  );
}

export function TabContent({ children }: { children: React.ReactNode }) {
  return (
    <div className="w-full min-w-[800px] max-w-4xl py-4 animate-in fade-in duration-200">
      {children}
    </div>
  );
}

// =============================================================================
// OverviewTab
// =============================================================================

export function OverviewTab({
  soul,
  agentData,
  claws,
  onUpdate,
}: {
  soul: AgentSoul | null;
  agentData: AgentDetail | null;
  claws: ClawConfig[];
  onUpdate: () => void;
}) {
  const toast = useToast();
  const [isEditingProvider, setIsEditingProvider] = useState(false);
  const [providers, setProviders] = useState<{ id: string; name: string }[]>([]);
  const [models, setModels] = useState<{ id: string; name: string }[]>([]);
  // Helper functions to safely get provider/model with fallback to 'default'
  const getSafeProvider = () => agentData?.provider || 'default';
  const getSafeModel = () => agentData?.model || 'default';
  const getSoulFallbackProviderId = () => {
    if (!soul?.provider || typeof soul.provider === 'string') return '';
    return soul.provider.fallbackProviderId || '';
  };
  const getSoulFallbackModelId = () => {
    if (!soul?.provider || typeof soul.provider === 'string') return '';
    return soul.provider.fallbackModelId || '';
  };

  const [editProvider, setEditProvider] = useState(getSafeProvider());
  const [editModel, setEditModel] = useState(getSafeModel());
  const [editFallbackProvider, setEditFallbackProvider] = useState(getSoulFallbackProviderId());
  const [editFallbackModel, setEditFallbackModel] = useState(getSoulFallbackModelId());
  const [fallbackModels, setFallbackModels] = useState<{ id: string; name: string }[]>([]);

  // Load providers when editing
  useEffect(() => {
    if (isEditingProvider) {
      providersApi
        .list()
        .then((data) => {
          const list = data.providers.map((p) => ({ id: p.id, name: p.name }));
          setProviders(list);
        })
        .catch(() => toast.error('Failed to load providers'));
    }
  }, [isEditingProvider]);

  // Load models when provider changes
  useEffect(() => {
    if (editProvider) {
      providersApi
        .models(editProvider)
        .then((data) => {
          setModels(data.models);
        })
        .catch(() => toast.error('Failed to load models'));
    }
  }, [editProvider]);

  // Load fallback models when fallback provider changes
  useEffect(() => {
    if (editFallbackProvider) {
      providersApi
        .models(editFallbackProvider)
        .then((data) => {
          setFallbackModels(data.models);
        })
        .catch(() => toast.error('Failed to load fallback models'));
    }
  }, [editFallbackProvider]);

  const handleSaveProvider = async () => {
    try {
      // Ensure we have valid values - fallback to 'default' if empty
      const providerToSave = editProvider || 'default';
      const modelToSave = editModel || 'default';

      if (soul) {
        // Update soul provider configuration
        await soulsApi.update(soul.agentId, {
          provider: {
            providerId: providerToSave,
            modelId: modelToSave,
            fallbackProviderId: editFallbackProvider || null,
            fallbackModelId: editFallbackModel || null,
          },
        });
      } else {
        toast.error('Agent data not available');
        return;
      }

      toast.success('Provider configuration updated');
      setIsEditingProvider(false);
      onUpdate();
    } catch (error) {
      toast.error(error instanceof Error ? error.message : 'Failed to update');
    }
  };

  return (
    <div className="space-y-4">
      {/* Agent info */}
      <div className="border border-border dark:border-dark-border rounded-xl p-4">
        <h3 className="text-sm font-semibold text-text-primary dark:text-dark-text-primary mb-3">
          Agent Info
        </h3>
        <div className="grid grid-cols-2 gap-2 text-xs">
          <InfoRow label="Type" value="Profile with an identity" />
          {soul && (
            <>
              <InfoRow label="Profile Version" value={`v${soul.evolution.version}`} />
              <InfoRow label="Autonomy Level" value={String(soul.autonomy.level)} />
              <InfoRow label="Mission" value={soul.purpose.mission} />
              <InfoRow
                label="Skills"
                value={
                  soul.skillAccess?.allowed?.length
                    ? `${soul.skillAccess.allowed.length} skill${soul.skillAccess.allowed.length !== 1 ? 's' : ''} enabled`
                    : 'No skills enabled'
                }
              />
            </>
          )}
        </div>
      </div>

      {/* Provider / Model Configuration */}
      <div className="border border-border dark:border-dark-border rounded-xl p-4">
        <div className="flex items-center justify-between mb-3">
          <h3 className="text-sm font-semibold text-text-primary dark:text-dark-text-primary flex items-center gap-2">
            <Cpu className="w-4 h-4 text-primary" />
            Provider & Model
          </h3>
          {agentData && !isEditingProvider && (
            <button
              onClick={() => {
                // Use safe getters to handle undefined/null values
                setEditProvider(getSafeProvider());
                setEditModel(getSafeModel());
                setEditFallbackProvider(getSoulFallbackProviderId());
                setEditFallbackModel(getSoulFallbackModelId());
                setIsEditingProvider(true);
              }}
              className="flex items-center gap-1 text-xs text-primary hover:text-primary-dark transition-colors"
            >
              <Settings2 className="w-3.5 h-3.5" /> Edit
            </button>
          )}
        </div>

        {agentData ? (
          isEditingProvider ? (
            <div className="space-y-3">
              <div className="grid grid-cols-2 gap-3">
                <div>
                  <label className="block text-xs text-text-muted dark:text-dark-text-muted mb-1">
                    Provider
                  </label>
                  <select
                    value={editProvider}
                    onChange={(e) => {
                      setEditProvider(e.target.value);
                      setEditModel(''); // Reset model when provider changes
                    }}
                    className="w-full rounded-lg border border-border dark:border-dark-border bg-bg-primary dark:bg-dark-bg-primary text-text-primary dark:text-dark-text-primary px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                  >
                    <option value="">Select provider...</option>
                    {providers.map((p) => (
                      <option key={p.id} value={p.id}>
                        {p.name}
                      </option>
                    ))}
                  </select>
                </div>
                <div>
                  <label className="block text-xs text-text-muted dark:text-dark-text-muted mb-1">
                    Model
                  </label>
                  <select
                    value={editModel}
                    onChange={(e) => setEditModel(e.target.value)}
                    disabled={!editProvider || models.length === 0}
                    className="w-full rounded-lg border border-border dark:border-dark-border bg-bg-primary dark:bg-dark-bg-primary text-text-primary dark:text-dark-text-primary px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary disabled:opacity-50"
                  >
                    <option value="">Select model...</option>
                    {models.map((m) => (
                      <option key={m.id} value={m.id}>
                        {m.name}
                      </option>
                    ))}
                  </select>
                </div>
              </div>

              {/* Fallback Configuration */}
              {soul && (
                <div className="border-t border-border dark:border-dark-border pt-3 mt-3">
                  <p className="text-xs text-text-muted dark:text-dark-text-muted mb-2">
                    Fallback Configuration (used if primary provider fails)
                  </p>
                  <div className="grid grid-cols-2 gap-3">
                    <div>
                      <label className="block text-xs text-text-muted dark:text-dark-text-muted mb-1">
                        Fallback Provider
                      </label>
                      <select
                        value={editFallbackProvider}
                        onChange={(e) => {
                          setEditFallbackProvider(e.target.value);
                          setEditFallbackModel('');
                        }}
                        className="w-full rounded-lg border border-border dark:border-dark-border bg-bg-primary dark:bg-dark-bg-primary text-text-primary dark:text-dark-text-primary px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary"
                      >
                        <option value="">None (optional)</option>
                        {providers.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.name}
                          </option>
                        ))}
                      </select>
                    </div>
                    <div>
                      <label className="block text-xs text-text-muted dark:text-dark-text-muted mb-1">
                        Fallback Model
                      </label>
                      <select
                        value={editFallbackModel}
                        onChange={(e) => setEditFallbackModel(e.target.value)}
                        disabled={!editFallbackProvider || fallbackModels.length === 0}
                        className="w-full rounded-lg border border-border dark:border-dark-border bg-bg-primary dark:bg-dark-bg-primary text-text-primary dark:text-dark-text-primary px-3 py-2 text-sm focus:outline-none focus:ring-2 focus:ring-primary disabled:opacity-50"
                      >
                        <option value="">Select model...</option>
                        {fallbackModels.map((m) => (
                          <option key={m.id} value={m.id}>
                            {m.name}
                          </option>
                        ))}
                      </select>
                    </div>
                  </div>
                </div>
              )}

              <div className="flex items-center gap-2 pt-2">
                <button
                  onClick={handleSaveProvider}
                  disabled={!editProvider || !editModel}
                  className="flex items-center gap-1 px-3 py-1.5 text-xs bg-primary hover:bg-primary-dark text-white rounded-lg disabled:opacity-50"
                >
                  <Check className="w-3.5 h-3.5" /> Save
                </button>
                <button
                  onClick={() => setIsEditingProvider(false)}
                  className="flex items-center gap-1 px-3 py-1.5 text-xs border border-border dark:border-dark-border text-text-muted hover:text-text-primary dark:hover:text-dark-text-primary rounded-lg"
                >
                  <X className="w-3.5 h-3.5" /> Cancel
                </button>
              </div>
            </div>
          ) : (
            <div className="space-y-2">
              <div className="grid grid-cols-2 gap-2 text-xs">
                <InfoRow label="Provider" value={agentData.provider || 'Default'} />
                <InfoRow label="Model" value={agentData.model || 'Default'} />
              </div>
              {getSoulFallbackProviderId() && (
                <div className="mt-2 pt-2 border-t border-border dark:border-dark-border">
                  <p className="text-xs text-text-muted dark:text-dark-text-muted mb-1">
                    Fallback:
                  </p>
                  <div className="grid grid-cols-2 gap-2 text-xs">
                    <InfoRow label="Provider" value={getSoulFallbackProviderId() || 'None'} />
                    <InfoRow label="Model" value={getSoulFallbackModelId() || 'Default'} />
                  </div>
                </div>
              )}
            </div>
          )
        ) : (
          <p className="text-xs text-text-muted dark:text-dark-text-muted">
            Agent data not available. Provider and model information is loaded from the main agent
            configuration.
          </p>
        )}
      </div>

      <section className="border border-border dark:border-dark-border rounded-xl p-4">
        <h3 className="text-sm font-semibold text-text-primary dark:text-dark-text-primary mb-1">
          Claws with this identity
        </h3>
        <p className="text-xs text-text-muted dark:text-dark-text-muted mb-3">
          They do its work and stay within its limits. Each has its own schedule, budget and
          history.
        </p>
        {claws.length === 0 && (
          <p className="text-xs text-text-muted dark:text-dark-text-muted">None yet.</p>
        )}
        <ul className="space-y-1.5 text-xs">
          {claws.map((claw) => (
            <li key={claw.id} className="flex gap-2">
              <span className="flex-1 text-text-primary dark:text-dark-text-primary">
                {claw.name}
              </span>
              <span className="text-text-muted dark:text-dark-text-muted">
                {claw.session?.state ?? 'stopped'}
              </span>
            </li>
          ))}
        </ul>
        <Link to="/agents/runners" className="mt-3 inline-block text-xs text-primary">
          Open runners →
        </Link>
      </section>
    </div>
  );
}

// =============================================================================
// ToolsTab
// =============================================================================

export function ToolsTab({
  tools,
  allowedTools,
  blockedTools,
  isLoading,
  onChange,
}: {
  tools: Tool[];
  allowedTools: string[];
  blockedTools: string[];
  isLoading: boolean;
  onChange: (allowed: string[], blocked: string[]) => void;
}) {
  return (
    <div className="space-y-4">
      <div className="flex items-center justify-between">
        <div>
          <h3 className="text-sm font-semibold text-text-primary dark:text-dark-text-primary">
            Tool Permissions
          </h3>
          <p className="text-xs text-text-muted dark:text-dark-text-muted mt-0.5">
            Control which tools this agent can access. Blocked tools are restricted, allowed tools
            are explicitly permitted, and neutral tools follow default behavior.
          </p>
        </div>
      </div>

      {isLoading ? (
        <div className="py-8 text-center">
          <LoadingSpinner message="Loading tools..." />
        </div>
      ) : tools.length === 0 ? (
        <p className="text-sm text-text-muted dark:text-dark-text-muted text-center py-8">
          No tools available.
        </p>
      ) : (
        <ToolSelector
          availableTools={tools.map((t) => ({
            name: t.name,
            description: t.description,
            category: t.category,
            provider: t.provider,
          }))}
          allowedTools={allowedTools}
          blockedTools={blockedTools}
          onChange={onChange}
        />
      )}
    </div>
  );
}
