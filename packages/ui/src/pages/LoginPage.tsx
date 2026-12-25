/**
 * Login Page
 *
 * Asks for the password, or lets the owner of a new server set the first one. Rendered outside Layout (no sidebar).
 */

import { useState, type FormEvent } from 'react';
import { Navigate } from 'react-router';
import { useAuth } from '../hooks/useAuth';
import { authApi } from '../api/endpoints/auth';
import { ShieldCheck } from '../components/icons';
import { dispatchSessionChanged } from '../utils/session-events';

const INPUT_CLS =
  'w-full px-3 py-2 rounded-lg border border-border dark:border-dark-border bg-bg-primary dark:bg-dark-bg-primary text-text-primary dark:text-dark-text-primary placeholder:text-text-muted dark:placeholder:text-dark-text-muted focus:outline-none focus:ring-2 focus:ring-primary/50 focus:border-primary';

export function LoginPage() {
  const { isAuthenticated, setupRequired, isLoading, login, refreshStatus } = useAuth();
  const [setupCode, setSetupCode] = useState('');
  const [repeated, setRepeated] = useState('');
  const [password, setPassword] = useState('');
  const [error, setError] = useState<string | null>(null);
  const [isSubmitting, setIsSubmitting] = useState(false);

  if (!isLoading && isAuthenticated) {
    return <Navigate to="/" replace />;
  }

  if (isLoading) {
    return (
      <div className="flex items-center justify-center min-h-screen bg-bg-primary dark:bg-dark-bg-primary">
        <div className="h-8 w-8 animate-spin rounded-full border-2 border-primary border-t-transparent" />
      </div>
    );
  }

  const handleSubmit = async (e: FormEvent) => {
    e.preventDefault();
    if (!password || isSubmitting) return;

    setError(null);
    if (setupRequired && password !== repeated) {
      setError('Passwords do not match');
      return;
    }
    setIsSubmitting(true);

    try {
      if (setupRequired) {
        await authApi.setPassword({ password }, setupCode.trim());
        dispatchSessionChanged(true);
        await refreshStatus();
      } else {
        await login(password);
      }
    } catch (err) {
      setError(err instanceof Error ? err.message : 'Login failed');
    } finally {
      setIsSubmitting(false);
    }
  };

  return (
    <div className="flex items-center justify-center min-h-screen bg-bg-primary dark:bg-dark-bg-primary">
      <div className="w-full max-w-sm mx-4">
        <div className="bg-bg-secondary dark:bg-dark-bg-secondary rounded-xl border border-border dark:border-dark-border p-8 shadow-lg">
          {/* Header */}
          <div className="text-center mb-6">
            <div className="inline-flex items-center justify-center w-12 h-12 rounded-full bg-primary/10 mb-3">
              <ShieldCheck className="w-6 h-6 text-primary" />
            </div>
            <h1 className="text-xl font-semibold text-text-primary dark:text-dark-text-primary">
              OwnPilot
            </h1>
            <p className="text-sm text-text-muted dark:text-dark-text-muted mt-1">
              {setupRequired
                ? 'Welcome! Set a password for this server.'
                : 'Enter your password to continue'}
            </p>
          </div>

          {/* Form */}
          <form onSubmit={handleSubmit} className="space-y-4">
            {setupRequired && (
              <div>
                <input
                  type="text"
                  value={setupCode}
                  onChange={(e) => setSetupCode(e.target.value)}
                  placeholder="Setup code"
                  aria-label="Setup code"
                  autoFocus
                  autoComplete="off"
                  spellCheck={false}
                  className={INPUT_CLS}
                />
                <p className="mt-1 text-xs text-text-muted dark:text-dark-text-muted">
                  The server writes it to its log when it starts. With Docker:{' '}
                  <code>docker logs ownpilot</code>
                </p>
              </div>
            )}
            <input
              type="password"
              value={password}
              onChange={(e) => setPassword(e.target.value)}
              placeholder={setupRequired ? 'New password (at least 8 characters)' : 'Password'}
              aria-label="Password"
              autoFocus={!setupRequired}
              autoComplete={setupRequired ? 'new-password' : 'current-password'}
              className={INPUT_CLS}
            />
            {setupRequired && (
              <input
                type="password"
                value={repeated}
                onChange={(e) => setRepeated(e.target.value)}
                placeholder="Repeat the password"
                aria-label="Repeat the password"
                autoComplete="new-password"
                className={INPUT_CLS}
              />
            )}

            {error && (
              <p className="text-sm text-error" role="alert">
                {error}
              </p>
            )}

            <button
              type="submit"
              disabled={!password || (setupRequired && !setupCode) || isSubmitting}
              className="w-full py-2 px-4 rounded-lg bg-primary text-white font-medium hover:bg-primary/90 disabled:opacity-50 disabled:cursor-not-allowed transition-colors"
            >
              {isSubmitting ? 'Signing in...' : setupRequired ? 'Set Password' : 'Sign In'}
            </button>
          </form>
        </div>
      </div>
    </div>
  );
}
