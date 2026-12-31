import { useEffect, useState } from 'react';
import {
  providerAuthApi,
  type ChatGptAction,
  type ChatGptState,
} from '../../api/endpoints/providerAuth';
import { safeExternalHref } from '../../utils/safe-url';

export function ChatGptLogin({ onChanged }: { onChanged?: () => void }) {
  const [state, setState] = useState<ChatGptState>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const pending = state?.status === 'pending';
  useEffect(() => {
    if (!pending || busy || error) return;
    let live = true;
    const timer = setTimeout(() => {
      providerAuthApi
        .chatGpt('status')
        .then((next) => {
          if (!live) return;
          if (next.status === 'disconnected') setError('Login did not complete. Please try again.');
          if (next.status === 'connected') onChanged?.();
          setState(next.status === 'pending' ? { ...state } : next);
        })
        .catch(() => {
          if (live) setError('Could not check login. Retry the status check.');
        });
    }, 3000);
    return () => {
      live = false;
      clearTimeout(timer);
    };
  }, [state, pending, busy, error, onChanged]);
  async function run(action: ChatGptAction) {
    setBusy(true);
    setError('');
    try {
      const next = await providerAuthApi.chatGpt(action);
      setState(next);
      if (next.status === 'connected' || next.status === 'disconnected') onChanged?.();
    } catch {
      setError('Could not reach Codex. Check the gateway installation and try again.');
    } finally {
      setBusy(false);
    }
  }
  const href = state?.url && safeExternalHref(state.url);
  const button =
    'rounded-md border border-border dark:border-dark-border px-3 py-2 text-sm disabled:opacity-50';
  return (
    <section
      aria-label="ChatGPT login"
      className="space-y-3 rounded-lg border border-border dark:border-dark-border p-4 text-text-primary dark:text-dark-text-primary"
    >
      <h3 className="font-semibold">ChatGPT</h3>
      <p className="text-sm">
        Requires the latest Codex CLI on the gateway. Use a device code for a remote gateway. Codex
        manages this login separately from your OpenAI API key.
      </p>
      <div className="flex flex-wrap items-center gap-2">
        {pending ? (
          <>
            {href && (
              <a className="underline" href={href} target="_blank" rel="noopener noreferrer">
                Open ChatGPT sign-in
              </a>
            )}
            {state.userCode && <code className="select-all break-all">{state.userCode}</code>}
            <button type="button" className={button} disabled={busy} onClick={() => run('cancel')}>
              Cancel
            </button>
          </>
        ) : state?.status === 'connected' ? (
          <button className={button} type="button" disabled={busy} onClick={() => run('logout')}>
            Sign out of ChatGPT
          </button>
        ) : (
          <>
            <button type="button" className={button} disabled={busy} onClick={() => run('chatgpt')}>
              Continue with ChatGPT
            </button>
            <button
              type="button"
              className={button}
              disabled={busy}
              onClick={() => run('chatgptDeviceCode')}
            >
              Use device code
            </button>
          </>
        )}
        {(!pending || error) && (
          <button type="button" className={button} disabled={busy} onClick={() => run('status')}>
            Check login
          </button>
        )}
      </div>
      <p role="status" className="text-sm">
        {error ||
          (busy
            ? 'Contacting Codex…'
            : pending
              ? 'Waiting for approval…'
              : state?.status === 'connected'
                ? 'Connected. Select ChatGPT in the model picker.'
                : state
                  ? 'Not connected.'
                  : '')}
      </p>
    </section>
  );
}
