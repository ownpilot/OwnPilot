/**
 * ProviderAuthPanel — OAuth 2.0 device-code sign-in for LLM providers.
 *
 * Lists every catalog provider, shows which can do OAuth, and surfaces
 * a sign-in button that drives the RFC 8628 device-code flow:
 *
 *   1. Click "Sign in" → gateway returns user_code + verification URL.
 *   2. Panel pops the URL in a new tab AND displays the user_code so the
 *      user can paste it on the verification page.
 *   3. Panel polls the gateway every `intervalSec` (server-recommended)
 *      until success / denial / expiry.
 *   4. On success the provider's `storedMethod` flips to oauth2_device_code
 *      and the "Sign in" button becomes "Sign out".
 *
 * Token values never cross the network back to the browser — only the
 * method label is reported.
 */

import { useCallback, useEffect, useRef, useState } from 'react';
import {
  providerAuthApi,
  type DeviceFlowStart,
  type ProviderAuthInfo,
  type ProviderOAuthOverride,
} from '../../api/endpoints/providerAuth';
import { useToast } from '../../components/ToastProvider';
import { Check, ExternalLink, Key, LogOut, RefreshCw, Settings } from '../../components/icons';
import { safeExternalHref } from '../../utils/safe-url';
import { ChatGptLogin } from './ChatGptLogin';

type FlowState =
  | { kind: 'idle' }
  | { kind: 'starting' }
  | {
      kind: 'awaiting';
      start: DeviceFlowStart;
      provider: string;
      intervalSec: number;
      expiresAtMs: number;
    }
  | { kind: 'polling'; provider: string };

interface ConfigDialogState {
  session: number;
  provider: string;
  form: ProviderOAuthOverride;
  loading: boolean;
  loadError?: string;
  saving: boolean;
  action?: 'save' | 'clear';
}

interface DeviceAttempt {
  provider: string;
  controller: AbortController;
}

export function ProviderAuthPanel({ onChanged }: { onChanged?: () => void }) {
  const toast = useToast();
  const [entries, setEntries] = useState<ProviderAuthInfo[] | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [flow, setFlow] = useState<FlowState>({ kind: 'idle' });
  const [showOnlyOAuth, setShowOnlyOAuth] = useState(true);
  const [configDialog, setConfigDialog] = useState<ConfigDialogState | null>(null);

  const pollTimerRef = useRef<number | null>(null);
  const mountedRef = useRef(false);
  const entriesRequestRef = useRef(0);
  const attemptRef = useRef<DeviceAttempt | null>(null);
  const configSessionRef = useRef(0);
  const configRevisionRef = useRef(0);
  const pendingConfigRef = useRef(new Set<string>());
  const [pendingConfig, setPendingConfig] = useState<ReadonlySet<string>>(new Set());

  const cancelPollTimer = useCallback(() => {
    if (pollTimerRef.current !== null) {
      window.clearTimeout(pollTimerRef.current);
      pollTimerRef.current = null;
    }
  }, []);
  const stopAttempt = useCallback(() => {
    const previous = attemptRef.current;
    attemptRef.current = null;
    cancelPollTimer();
    previous?.controller.abort();
  }, [cancelPollTimer]);
  const ownsAttempt = useCallback(
    (attempt: DeviceAttempt) => mountedRef.current && attemptRef.current === attempt,
    []
  );

  const fetchEntries = useCallback(async () => {
    if (!mountedRef.current) return;
    const request = ++entriesRequestRef.current;
    const isCurrent = () => mountedRef.current && entriesRequestRef.current === request;
    setIsLoading(true);
    try {
      const data = await providerAuthApi.listProviders();
      if (isCurrent()) setEntries(data.providers);
    } catch {
      if (isCurrent()) {
        toast.error('Failed to load provider auth state');
        setEntries((previous) => previous ?? []);
      }
    } finally {
      if (isCurrent()) setIsLoading(false);
    }
  }, [toast]);

  useEffect(() => {
    mountedRef.current = true;
    fetchEntries();
    return () => {
      mountedRef.current = false;
      entriesRequestRef.current++;
      configSessionRef.current++;
      stopAttempt();
    };
  }, [fetchEntries, stopAttempt]);

  const pollOnce = useCallback(
    async (attempt: DeviceAttempt, intervalSec: number, expiresAtMs: number) => {
      if (!ownsAttempt(attempt)) return;
      const { provider } = attempt;
      if (Date.now() >= expiresAtMs) {
        stopAttempt();
        toast.error('Device code expired before authorization completed');
        setFlow({ kind: 'idle' });
        await fetchEntries();
        return;
      }

      try {
        const result = await providerAuthApi.pollDeviceFlow(provider, {
          signal: attempt.controller.signal,
        });
        if (!ownsAttempt(attempt)) return;
        if (result.status === 'success') {
          stopAttempt();
          toast.success(`Signed in to ${provider}`);
          setFlow({ kind: 'idle' });
          await fetchEntries();
          return;
        }
        if (result.status === 'pending') {
          const nextInterval = result.intervalSec ?? intervalSec;
          pollTimerRef.current = window.setTimeout(() => {
            pollTimerRef.current = null;
            pollOnce(attempt, nextInterval, expiresAtMs);
          }, nextInterval * 1000);
          return;
        }
        stopAttempt();
        if (result.status === 'expired') {
          toast.error('Device code expired');
        } else if (result.status === 'denied') {
          toast.error(`Sign-in denied${result.reason ? `: ${result.reason}` : ''}`);
        } else {
          toast.error(`Sign-in failed${result.reason ? `: ${result.reason}` : ''}`);
        }
        setFlow({ kind: 'idle' });
        await fetchEntries();
      } catch {
        if (!ownsAttempt(attempt)) return;
        stopAttempt();
        toast.error('Polling failed');
        setFlow({ kind: 'idle' });
      }
    },
    [fetchEntries, toast, ownsAttempt, stopAttempt]
  );

  const loadConfig = useCallback(async (provider: string, session: number) => {
    try {
      const { override } = await providerAuthApi.getConfig(provider);
      if (!mountedRef.current || configSessionRef.current !== session) return;
      setConfigDialog((prev) =>
        prev?.session === session
          ? { ...prev, form: { ...override, ...prev.form }, loading: false, loadError: undefined }
          : prev
      );
    } catch {
      if (!mountedRef.current || configSessionRef.current !== session) return;
      setConfigDialog((prev) =>
        prev?.session === session
          ? {
              ...prev,
              loading: false,
              loadError: 'Failed to load OAuth config. Retry before saving changes.',
            }
          : prev
      );
    }
  }, []);

  const openConfigDialog = useCallback(
    async (provider: string) => {
      if (pendingConfigRef.current.has(provider)) return;
      const session = ++configSessionRef.current;
      configRevisionRef.current = 0;
      setConfigDialog({ session, provider, form: {}, loading: true, saving: false });
      await loadConfig(provider, session);
    },
    [loadConfig]
  );

  const closeConfigDialog = useCallback(() => {
    configSessionRef.current++;
    setConfigDialog(null);
  }, []);

  const retryConfig = useCallback(() => {
    if (!configDialog || configDialog.loading) return;
    const { provider, session } = configDialog;
    setConfigDialog((prev) =>
      prev?.session === session ? { ...prev, loading: true, loadError: undefined } : prev
    );
    void loadConfig(provider, session);
  }, [configDialog, loadConfig]);

  const updateConfigField = useCallback(
    (field: keyof ProviderOAuthOverride, value: string | string[] | undefined) => {
      configRevisionRef.current++;
      setConfigDialog((prev) =>
        prev ? { ...prev, form: { ...prev.form, [field]: value } } : prev
      );
    },
    []
  );

  const handleConfigSave = useCallback(async () => {
    if (
      !configDialog ||
      configDialog.loading ||
      configDialog.loadError ||
      pendingConfigRef.current.has(configDialog.provider)
    )
      return;
    const { provider, session, form } = configDialog;
    const revision = configRevisionRef.current;
    pendingConfigRef.current.add(provider);
    setPendingConfig(new Set(pendingConfigRef.current));
    setConfigDialog((prev) =>
      prev?.session === session ? { ...prev, saving: true, action: 'save' } : prev
    );
    try {
      await providerAuthApi.setConfig(provider, form);
      if (!mountedRef.current) return;
      const newerEdits =
        configSessionRef.current === session && configRevisionRef.current !== revision;
      toast.success(
        newerEdits
          ? `Saved OAuth config for ${provider}; newer edits are still unsaved`
          : `Saved OAuth config for ${provider}`
      );
      setConfigDialog((prev) =>
        prev?.session !== session ? prev : newerEdits ? { ...prev, saving: false } : null
      );
      await fetchEntries();
    } catch (err) {
      if (!mountedRef.current) return;
      const message = err instanceof Error ? err.message : 'Failed to save config';
      toast.error(message);
      setConfigDialog((prev) => (prev?.session === session ? { ...prev, saving: false } : prev));
    } finally {
      pendingConfigRef.current.delete(provider);
      if (mountedRef.current) setPendingConfig(new Set(pendingConfigRef.current));
    }
  }, [configDialog, fetchEntries, toast]);

  const handleConfigClear = useCallback(async () => {
    if (
      !configDialog ||
      configDialog.loading ||
      configDialog.loadError ||
      pendingConfigRef.current.has(configDialog.provider)
    )
      return;
    const { provider, session } = configDialog;
    const revision = configRevisionRef.current;
    pendingConfigRef.current.add(provider);
    setPendingConfig(new Set(pendingConfigRef.current));
    setConfigDialog((prev) =>
      prev?.session === session ? { ...prev, saving: true, action: 'clear' } : prev
    );
    try {
      await providerAuthApi.clearConfig(provider);
      if (!mountedRef.current) return;
      const newerEdits =
        configSessionRef.current === session && configRevisionRef.current !== revision;
      toast.success(
        newerEdits
          ? `Cleared OAuth config for ${provider}; newer edits are still unsaved`
          : `Cleared OAuth config for ${provider}`
      );
      setConfigDialog((prev) =>
        prev?.session !== session ? prev : newerEdits ? { ...prev, saving: false } : null
      );
      await fetchEntries();
    } catch {
      if (mountedRef.current) {
        toast.error('Failed to clear config');
        setConfigDialog((prev) => (prev?.session === session ? { ...prev, saving: false } : prev));
      }
    } finally {
      pendingConfigRef.current.delete(provider);
      if (mountedRef.current) setPendingConfig(new Set(pendingConfigRef.current));
    }
  }, [configDialog, fetchEntries, toast]);

  const handleStart = useCallback(
    async (provider: string) => {
      if (!mountedRef.current || isLoading || attemptRef.current) return;
      cancelPollTimer();
      const attempt: DeviceAttempt = { provider, controller: new AbortController() };
      attemptRef.current = attempt;
      setFlow({ kind: 'starting' });
      try {
        const start = await providerAuthApi.startDeviceFlow(provider, {
          signal: attempt.controller.signal,
        });
        if (!ownsAttempt(attempt)) return;
        const expiresAtMs = Date.now() + start.expiresIn * 1000;
        setFlow({
          kind: 'awaiting',
          start,
          provider,
          intervalSec: start.interval,
          expiresAtMs,
        });
        // Pop the verification URL automatically so the user doesn't have
        // to copy it. Prefer the "complete" variant which embeds user_code.
        const target = start.verificationUriComplete ?? start.verificationUri;
        const safeTarget = safeExternalHref(target);
        if (!safeTarget) {
          stopAttempt();
          toast.error('Provider returned an unsafe verification URL.');
          setFlow({ kind: 'idle' });
          return;
        }
        window.open(safeTarget, '_blank', 'noopener,noreferrer');
        pollTimerRef.current = window.setTimeout(() => {
          pollTimerRef.current = null;
          pollOnce(attempt, start.interval, expiresAtMs);
        }, start.interval * 1000);
      } catch (err) {
        if (!ownsAttempt(attempt)) return;
        stopAttempt();
        const message = err instanceof Error ? err.message : 'Failed to start sign-in';
        toast.error(message);
        setFlow({ kind: 'idle' });
      }
    },
    [pollOnce, toast, isLoading, cancelPollTimer, ownsAttempt, stopAttempt]
  );

  const handleCancel = useCallback(() => {
    stopAttempt();
    setFlow({ kind: 'idle' });
  }, [stopAttempt]);

  const handleSignOut = useCallback(
    async (provider: string) => {
      try {
        await providerAuthApi.signOut(provider);
        toast.success(`Signed out of ${provider}`);
        await fetchEntries();
      } catch {
        toast.error('Sign-out failed');
      }
    },
    [fetchEntries, toast]
  );

  const configBusy =
    !!configDialog && (configDialog.saving || pendingConfig.has(configDialog.provider));

  if (isLoading && entries === null) {
    return (
      <p className="text-sm text-text-muted dark:text-dark-text-muted py-4 text-center">
        Loading providers...
      </p>
    );
  }

  const visible = (entries ?? []).filter((e) => (showOnlyOAuth ? e.oauthCapable : true));
  const verificationHref =
    flow.kind === 'awaiting'
      ? safeExternalHref(flow.start.verificationUriComplete ?? flow.start.verificationUri)
      : undefined;

  return (
    <div className="space-y-4">
      <ChatGptLogin onChanged={onChanged} />
      <div className="flex items-center justify-between gap-2">
        <p className="text-xs text-text-muted dark:text-dark-text-muted">
          Sign in with your provider account to use models without an API key. The token is stored
          gateway-side and refreshed automatically.
        </p>
        <div className="flex items-center gap-2">
          <label className="text-xs text-text-muted dark:text-dark-text-muted flex items-center gap-1">
            <input
              type="checkbox"
              checked={showOnlyOAuth}
              onChange={(e) => setShowOnlyOAuth(e.target.checked)}
            />
            OAuth-capable only
          </label>
          <button
            onClick={fetchEntries}
            className="text-xs text-primary hover:underline flex items-center gap-1"
            aria-label="Refresh provider list"
          >
            <RefreshCw className="w-3 h-3" /> Refresh
          </button>
        </div>
      </div>

      {flow.kind === 'awaiting' && (
        <div className="border border-primary rounded-lg p-4 bg-primary/5 space-y-2">
          <p className="text-sm font-medium">Awaiting authorization for {flow.provider}</p>
          <p className="text-xs text-text-muted dark:text-dark-text-muted">
            Enter this code on the verification page:
          </p>
          <p className="font-mono text-2xl tracking-widest text-text-primary dark:text-dark-text-primary">
            {flow.start.userCode}
          </p>
          <div className="flex items-center gap-2 text-xs">
            {verificationHref && (
              <a
                href={verificationHref}
                target="_blank"
                rel="noopener noreferrer"
                className="text-primary hover:underline flex items-center gap-1"
              >
                <ExternalLink className="w-3 h-3" />
                Open verification page
              </a>
            )}
            <span>·</span>
            <button
              onClick={handleCancel}
              className="text-text-muted dark:text-dark-text-muted hover:text-danger"
            >
              Cancel
            </button>
          </div>
        </div>
      )}

      {visible.length === 0 ? (
        <p className="text-sm text-text-muted dark:text-dark-text-muted py-4 text-center">
          {showOnlyOAuth ? 'No OAuth-capable providers configured yet.' : 'No providers found.'}
        </p>
      ) : (
        <ul className="divide-y divide-border dark:divide-dark-border border border-border dark:border-dark-border rounded-lg overflow-hidden">
          {visible.map((entry) => {
            const isSignedIn = entry.storedMethod !== undefined;
            const isOAuth =
              entry.storedMethod === 'oauth2_device_code' || entry.storedMethod === 'oauth2_pkce';
            const busy =
              (flow.kind === 'starting' || flow.kind === 'awaiting') &&
              flow.kind === 'awaiting' &&
              flow.provider === entry.provider;
            return (
              <li
                key={entry.provider}
                className="px-3 py-2 flex items-center gap-3 text-sm hover:bg-bg-secondary dark:hover:bg-dark-bg-secondary"
              >
                <div className="flex-1 min-w-0">
                  <div className="flex items-center gap-2">
                    <span className="font-medium text-text-primary dark:text-dark-text-primary">
                      {entry.provider}
                    </span>
                    {entry.oauthCapable && (
                      <span className="text-xs text-primary border border-primary/40 rounded px-1.5">
                        OAuth
                      </span>
                    )}
                    {isSignedIn && (
                      <span className="text-xs text-success flex items-center gap-0.5">
                        <Check className="w-3 h-3" />
                        {entry.storedMethod}
                      </span>
                    )}
                  </div>
                  {entry.expiresAt && (
                    <div className="text-xs text-text-muted dark:text-dark-text-muted mt-0.5">
                      Token expires {new Date(entry.expiresAt).toLocaleString()}
                    </div>
                  )}
                </div>

                {entry.oauthCapable && !isOAuth && entry.oauthReady && (
                  <button
                    onClick={() => handleStart(entry.provider)}
                    disabled={
                      isLoading || busy || flow.kind === 'awaiting' || flow.kind === 'starting'
                    }
                    className="px-2 py-1 text-xs rounded bg-primary text-white hover:bg-primary-hover disabled:opacity-50 flex items-center gap-1"
                  >
                    <Key className="w-3 h-3" />
                    Sign in
                  </button>
                )}
                {entry.oauthCapable && !isOAuth && !entry.oauthReady && (
                  <span
                    className="text-xs text-warning border border-warning/40 rounded px-1.5"
                    title="Catalog declares OAuth but missing required fields — click Configure to add your own OAuth app credentials"
                  >
                    Needs config
                  </span>
                )}
                {isSignedIn && (
                  <button
                    onClick={() => handleSignOut(entry.provider)}
                    className="px-2 py-1 text-xs rounded border border-border dark:border-dark-border hover:bg-danger/10 hover:text-danger flex items-center gap-1"
                  >
                    <LogOut className="w-3 h-3" />
                    Sign out
                  </button>
                )}
                <button
                  onClick={() => openConfigDialog(entry.provider)}
                  disabled={pendingConfig.has(entry.provider)}
                  className="px-2 py-1 text-xs rounded border border-border dark:border-dark-border hover:bg-bg-tertiary dark:hover:bg-dark-bg-tertiary flex items-center gap-1 disabled:opacity-50 disabled:cursor-wait"
                  title="Configure OAuth app (deviceCodeUrl, clientId, scopes...)"
                >
                  <Settings className="w-3 h-3" />
                  Configure
                </button>
              </li>
            );
          })}
        </ul>
      )}

      {configDialog && (
        <div
          className="fixed inset-0 z-50 bg-black/50 flex items-center justify-center p-4"
          onClick={closeConfigDialog}
        >
          <div
            className="bg-bg-primary dark:bg-dark-bg-primary border border-border dark:border-dark-border rounded-lg p-5 max-w-lg w-full space-y-3"
            onClick={(e) => e.stopPropagation()}
          >
            <h3 className="text-sm font-semibold text-text-primary dark:text-dark-text-primary">
              OAuth app config — {configDialog.provider}
            </h3>
            <p className="text-xs text-text-muted dark:text-dark-text-muted">
              Bring your own OAuth app. Empty fields fall back to the built-in catalog values.
              Required for sign-in: device code URL, token URL, and client ID.
            </p>
            {configDialog.loading && (
              <p role="status" className="text-xs text-text-muted dark:text-dark-text-muted">
                Loading OAuth configuration...
              </p>
            )}
            {configDialog.loadError && (
              <div role="alert" className="rounded border border-error/30 bg-error/10 p-2 text-xs">
                <p>{configDialog.loadError}</p>
                <button onClick={retryConfig} className="mt-1 text-primary hover:underline">
                  Retry
                </button>
              </div>
            )}
            <div className="space-y-2 text-xs">
              {[
                {
                  key: 'deviceCodeUrl' as const,
                  label: 'Device code URL',
                  ph: 'https://github.com/login/device/code',
                },
                {
                  key: 'tokenUrl' as const,
                  label: 'Token URL',
                  ph: 'https://github.com/login/oauth/access_token',
                },
                {
                  key: 'authorizationUrl' as const,
                  label: 'Authorization URL (PKCE only)',
                  ph: '',
                },
                { key: 'clientId' as const, label: 'Client ID', ph: 'your-app-client-id' },
              ].map((field) => (
                <label key={field.key} className="block">
                  <span className="block text-text-muted dark:text-dark-text-muted mb-0.5">
                    {field.label}
                  </span>
                  <input
                    type="text"
                    value={configDialog.form[field.key] ?? ''}
                    placeholder={field.ph}
                    onChange={(e) => updateConfigField(field.key, e.target.value || undefined)}
                    className="w-full px-2 py-1 bg-bg-secondary dark:bg-dark-bg-secondary border border-border dark:border-dark-border rounded text-text-primary dark:text-dark-text-primary"
                  />
                </label>
              ))}
              <label className="block">
                <span className="block text-text-muted dark:text-dark-text-muted mb-0.5">
                  Scopes (space-separated)
                </span>
                <input
                  type="text"
                  value={configDialog.form.scopes?.join(' ') ?? ''}
                  placeholder="read:user models"
                  onChange={(e) => {
                    const parts = e.target.value
                      .split(/\s+/)
                      .map((s) => s.trim())
                      .filter(Boolean);
                    updateConfigField('scopes', parts.length > 0 ? parts : undefined);
                  }}
                  className="w-full px-2 py-1 bg-bg-secondary dark:bg-dark-bg-secondary border border-border dark:border-dark-border rounded text-text-primary dark:text-dark-text-primary"
                />
              </label>
            </div>
            <div className="flex justify-between gap-2 pt-2">
              <button
                onClick={handleConfigClear}
                disabled={configBusy || configDialog.loading || !!configDialog.loadError}
                className="px-2 py-1 text-xs rounded border border-border dark:border-dark-border hover:bg-danger/10 hover:text-danger disabled:opacity-50"
              >
                {configBusy && configDialog.action === 'clear' ? 'Clearing...' : 'Clear override'}
              </button>
              <div className="flex gap-2">
                <button
                  onClick={closeConfigDialog}
                  className="px-3 py-1 text-xs rounded border border-border dark:border-dark-border hover:bg-bg-secondary dark:hover:bg-dark-bg-secondary disabled:opacity-50"
                >
                  Cancel
                </button>
                <button
                  onClick={handleConfigSave}
                  disabled={configBusy || configDialog.loading || !!configDialog.loadError}
                  className="px-3 py-1 text-xs rounded bg-primary text-white hover:bg-primary-hover disabled:opacity-50"
                >
                  {configBusy && configDialog.action !== 'clear' ? 'Saving...' : 'Save'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
