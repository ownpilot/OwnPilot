/**
 * Auth API Endpoints
 *
 * UI password authentication for the web dashboard.
 */

import { apiClient } from '../client';

export interface AuthStatus {
  passwordConfigured: boolean;
  authenticated: boolean;
  /** The server is on the network and nobody has set its first password. */
  setupRequired?: boolean;
}

export interface LoginResponse {
  expiresAt: string;
}

export interface PasswordResponse {
  message: string;
  expiresAt?: string;
}

export interface SessionsResponse {
  activeSessions: number;
}

export const authApi = {
  /** Check auth status (public) */
  status: () => apiClient.get<AuthStatus>('/auth/status'),

  /** Login with password (public) */
  login: (password: string) => apiClient.post<LoginResponse>('/auth/login', { password }),

  /** Logout current session */
  logout: () => apiClient.post<{ message: string }>('/auth/logout'),

  /**
   * Set or change password. First-time setup (no password configured yet) must
   * carry the setup code of the server (its log shows it); the gateway rejects it otherwise.
   */
  setPassword: (data: { password: string; currentPassword?: string }, bootstrapToken?: string) =>
    apiClient.post<PasswordResponse>(
      '/auth/password',
      data,
      bootstrapToken ? { headers: { 'X-Bootstrap-Token': bootstrapToken } } : undefined
    ),

  /** Remove password */
  removePassword: () => apiClient.delete<{ message: string }>('/auth/password'),

  /** Get active session count */
  sessions: () => apiClient.get<SessionsResponse>('/auth/sessions'),
};
