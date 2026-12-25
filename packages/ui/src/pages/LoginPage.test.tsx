// @vitest-environment happy-dom

/** LoginPage: the login, and the first password of a new server. */

import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { act } from 'react';
import { MemoryRouter } from 'react-router';
import { cleanup, hasText, render } from '../test-harness';

const auth = vi.hoisted(() => ({
  isAuthenticated: false,
  isLoading: false,
  setupRequired: false,
  login: vi.fn(),
  refreshStatus: vi.fn(),
}));
const setPassword = vi.hoisted(() => vi.fn());

vi.mock('../hooks/useAuth', () => ({ useAuth: () => auth }));
vi.mock('../api/endpoints/auth', () => ({ authApi: { setPassword } }));

import { LoginPage } from './LoginPage';

const open = () =>
  render(
    <MemoryRouter>
      <LoginPage />
    </MemoryRouter>
  );

function type(c: HTMLElement, label: string, text: string) {
  const input = c.querySelector<HTMLInputElement>(`[aria-label="${label}"]`)!;
  act(() => {
    Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, 'value')!.set!.call(input, text);
    input.dispatchEvent(new Event('input', { bubbles: true }));
  });
}

const submit = (c: HTMLElement) =>
  act(async () => {
    c.querySelector('form')!.dispatchEvent(
      new Event('submit', { bubbles: true, cancelable: true })
    );
  });

beforeEach(() => {
  Object.assign(auth, { isAuthenticated: false, isLoading: false, setupRequired: false });
  auth.login.mockReset();
  auth.refreshStatus.mockReset();
  setPassword.mockReset();
});
afterEach(cleanup);

describe('LoginPage', () => {
  it('logs in with the password', async () => {
    const c = open();
    expect(c.querySelector('[aria-label="Setup code"]')).toBeNull();
    type(c, 'Password', 'secret-123');
    await submit(c);
    expect(auth.login).toHaveBeenCalledWith('secret-123');
    expect(setPassword).not.toHaveBeenCalled();
  });

  it('shows why a login failed', async () => {
    auth.login.mockRejectedValue(new Error('Invalid password'));
    const c = open();
    type(c, 'Password', 'wrong');
    await submit(c);
    expect(hasText(c, 'Invalid password')).toBe(true);
  });

  it('sets the first password with the setup code', async () => {
    auth.setupRequired = true;
    const c = open();
    type(c, 'Setup code', ' code ');
    type(c, 'Password', 'secret-123');
    type(c, 'Repeat the password', 'secret-124');
    await submit(c);
    expect(hasText(c, 'Passwords do not match')).toBe(true);
    expect(setPassword).not.toHaveBeenCalled();

    type(c, 'Repeat the password', 'secret-123');
    await submit(c);
    expect(setPassword).toHaveBeenCalledWith({ password: 'secret-123' }, 'code');
    expect(auth.refreshStatus).toHaveBeenCalled();
    expect(auth.login).not.toHaveBeenCalled();
  });

  it('does not show the form to somebody who is logged in', () => {
    auth.isAuthenticated = true;
    expect(open().querySelector('form')).toBeNull();
  });
});
