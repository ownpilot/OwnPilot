/**
 * Tasks API Endpoints
 */

import { apiClient } from '../client';
import type { Task } from '../../types';

export const tasksApi = {
  list: async (params?: { status?: string[] }): Promise<Task[]> => {
    const statuses = params?.status;
    // GET /tasks reads a single `status` value (Hono's c.req.query returns the first of
    // a repeated param), so a multi-status filter is applied here over the full list.
    if (statuses && statuses.length > 1) {
      const all = await apiClient.get<Task[]>('/tasks', { params: undefined });
      return all.filter((t) => statuses.includes(t.status));
    }
    return apiClient.get<Task[]>('/tasks', {
      params: statuses ? { status: statuses } : undefined,
    });
  },
  create: (body: Record<string, unknown>) => apiClient.post<Task>('/tasks', body),
  update: (id: string, body: Record<string, unknown>) =>
    apiClient.patch<Task>(`/tasks/${id}`, body),
  complete: (id: string) => apiClient.post<Task>(`/tasks/${id}/complete`),
  delete: (id: string) => apiClient.delete<void>(`/tasks/${id}`),
};
