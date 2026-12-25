// @vitest-environment happy-dom
/**
 * SecurityPage smoke test — mount, status/session load, first-time setup with
 * the bootstrap token (F500), change-password path, and API failure handling.
 */

import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { render, cleanup, flushAsyncUpdates, hasText } from '../test-harness';
import { SecurityPage } from './SecurityPage';

const { mockSessions, mockSetPassword, mockRemovePassword, authState } = vi.hoisted(() => ({
  mockSessions: vi.fn(),
  mockSetPassword: vi.fn(),
  mockRemovePassword: vi.fn(),
  authState: { passwordConfigured: false, refreshStatus: vi.fn() },
}));

vi.mock('../api/endpoints/auth', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../api/endpoints/auth')>();
  return {
    ...actual,
    authApi: {
      ...actual.authApi,
      sessions: mockSessions,
      setPassword: mockSetPassword,
      removePassword: mockRemovePassword,
    },
  };
});

vi.mock('../hooks/useAuth', () => ({
  useAuth: () => ({
    isAuthenticated: true,
    isLoading: false,
    login: vi.fn(),
    logout: vi.fn(),
    passwordConfigured: authState.passwordConfigured,
    refreshStatus: authState.refreshStatus,
  }),
}));

const mockToast = { success: vi.fn(), error: vi.fn(), info: vi.fn(), warning: vi.fn() };
vi.mock('../components/ToastProvider', () => ({ useToast: () => mockToast }));

vi.mock('../components/ConfirmDialog', () => ({
  useDialog: () => ({
    confirm: vi.fn().mockResolvedValue(true),
    alert: vi.fn(),
    prompt: vi.fn(),
  }),
}));

vi.mock('../components/icons', async () => {
  const { createIconStubs } = await import('../test-harness');
  return createIconStubs();
});

function renderSecurityTab() {
  return render(
    <MemoryRouter initialEntries={['/security?tab=security']}>
      <SecurityPage />
    </MemoryRouter>
  );
}

function inputByLabel(container: HTMLElement, labelText: string): HTMLInputElement | null {
  for (const label of Array.from(container.querySelectorAll('label'))) {
    if (label.textContent?.trim() === labelText) {
      return (label.parentElement?.querySelector('input') as HTMLInputElement | null) ?? null;
    }
  }
  return null;
}

function typeInto(input: HTMLInputElement, value: string) {
  act(() => {
    const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set;
    setter?.call(input, value);
    input.dispatchEvent(new window.Event('input', { bubbles: true }));
  });
}

async function submit(container: HTMLElement) {
  await act(async () => {
    container
      .querySelector('form')!
      .dispatchEvent(new window.Event('submit', { bubbles: true, cancelable: true }));
  });
  await flushAsyncUpdates();
}

describe('SecurityPage', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    authState.passwordConfigured = false;
    authState.refreshStatus.mockResolvedValue(undefined);
    mockSessions.mockResolvedValue({ activeSessions: 2 });
    mockSetPassword.mockResolvedValue({ message: 'Password set' });
    mockRemovePassword.mockResolvedValue({ message: 'removed' });
  });

  afterEach(cleanup);

  it('mounts on the home tab without throwing', () => {
    expect(() =>
      render(
        <MemoryRouter initialEntries={['/security']}>
          <SecurityPage />
        </MemoryRouter>
      )
    ).not.toThrow();
  });

  it('loads the session count when a password is configured', async () => {
    authState.passwordConfigured = true;
    const container = renderSecurityTab();
    await flushAsyncUpdates();

    expect(mockSessions).toHaveBeenCalled();
    expect(hasText(container, 'Enabled')).toBe(true);
    expect(hasText(container, 'Active Sessions')).toBe(true);
    expect(hasText(container, '2')).toBe(true);
    expect(inputByLabel(container, 'Bootstrap Token')).toBeNull();
  });

  it('shows the unprotected state with a bootstrap token field and no session call', async () => {
    const container = renderSecurityTab();
    await flushAsyncUpdates();

    expect(mockSessions).not.toHaveBeenCalled();
    expect(hasText(container, 'Disabled')).toBe(true);
    expect(inputByLabel(container, 'Bootstrap Token')).not.toBeNull();
  });

  it('sends the bootstrap token with first-time password setup (F500)', async () => {
    const container = renderSecurityTab();
    await flushAsyncUpdates();

    typeInto(inputByLabel(container, 'Bootstrap Token')!, 'operator-boot-token');
    typeInto(inputByLabel(container, 'Password')!, 'new-password-1');
    typeInto(inputByLabel(container, 'Confirm Password')!, 'new-password-1');
    await submit(container);

    expect(mockSetPassword).toHaveBeenCalledWith(
      { password: 'new-password-1', currentPassword: undefined },
      'operator-boot-token'
    );
    expect(authState.refreshStatus).toHaveBeenCalled();
    expect(mockToast.success).toHaveBeenCalledWith('Password set');
  });

  it('refuses first-time setup without a bootstrap token', async () => {
    const container = renderSecurityTab();
    await flushAsyncUpdates();

    typeInto(inputByLabel(container, 'Password')!, 'new-password-1');
    typeInto(inputByLabel(container, 'Confirm Password')!, 'new-password-1');
    await submit(container);

    expect(mockSetPassword).not.toHaveBeenCalled();
    expect(hasText(container, 'Bootstrap token is required')).toBe(true);
  });

  it('changes an existing password without a bootstrap token', async () => {
    authState.passwordConfigured = true;
    const container = renderSecurityTab();
    await flushAsyncUpdates();

    typeInto(inputByLabel(container, 'Current Password')!, 'old-password-1');
    typeInto(inputByLabel(container, 'New Password')!, 'new-password-1');
    typeInto(inputByLabel(container, 'Confirm Password')!, 'new-password-1');
    await submit(container);

    expect(mockSetPassword).toHaveBeenCalledWith(
      { password: 'new-password-1', currentPassword: 'old-password-1' },
      undefined
    );
  });

  it('survives failing APIs: shows the server error and a placeholder session count', async () => {
    authState.passwordConfigured = true;
    mockSessions.mockRejectedValue(new Error('offline'));
    mockSetPassword.mockRejectedValue(new Error('Current password is incorrect'));
    const container = renderSecurityTab();
    await flushAsyncUpdates();

    expect(hasText(container, 'Active Sessions')).toBe(true);
    expect(hasText(container, '-')).toBe(true);

    typeInto(inputByLabel(container, 'Current Password')!, 'wrong-password');
    typeInto(inputByLabel(container, 'New Password')!, 'new-password-1');
    typeInto(inputByLabel(container, 'Confirm Password')!, 'new-password-1');
    await submit(container);

    expect(hasText(container, 'Current password is incorrect')).toBe(true);
    expect(mockToast.success).not.toHaveBeenCalled();
  });
});
