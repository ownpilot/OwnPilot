/**
 * Soul CLI Commands Tests
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ============================================================================
// Mocks
// ============================================================================

const mockFetch = vi.fn();
vi.stubGlobal('fetch', mockFetch);

function apiOk<T>(data: T) {
  return { ok: true, status: 200, json: async () => ({ success: true, data }) };
}

function apiErr(status = 500) {
  return {
    ok: false,
    status,
    json: async () => ({ error: { code: 'INTERNAL_ERROR', message: 'Server error' } }),
  };
}

// ============================================================================
// Import after mocks
// ============================================================================

import { soulList, soulGet, soulDelete, soulFeedback, soulVersions } from './soul.js';

describe('Soul CLI Commands', () => {
  let logSpy: ReturnType<typeof vi.spyOn>;
  let errorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    vi.clearAllMocks();
    logSpy = vi.spyOn(console, 'log').mockImplementation(() => {});
    errorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  // --------------------------------------------------------------------------
  // Soul
  // --------------------------------------------------------------------------

  describe('soulList', () => {
    it('lists souls', async () => {
      mockFetch.mockResolvedValueOnce(
        apiOk({
          items: [
            {
              agentId: 'soul-1',
              identity: { name: 'Helper Bot', emoji: '🧠' },
              autonomy: { level: 2 },
              evolution: { version: 3 },
            },
          ],
          total: 1,
        })
      );

      await soulList();

      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Agent Souls (1)'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Helper Bot'));
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Autonomy: 2'));
    });

    it('shows empty message', async () => {
      mockFetch.mockResolvedValueOnce(apiOk({ items: [], total: 0 }));

      await soulList();

      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('No souls'));
    });
  });

  describe('soulGet', () => {
    it('prints soul JSON', async () => {
      mockFetch.mockResolvedValueOnce(apiOk({ agentId: 'soul-1', name: 'Helper' }));

      await soulGet('soul-1');

      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('"agentId"'));
    });

    it('shows usage when no agentId', async () => {
      await soulGet('');
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Usage'));
    });
  });

  describe('soulDelete', () => {
    it('deletes soul', async () => {
      mockFetch.mockResolvedValueOnce(apiOk(null));
      await soulDelete('soul-1');
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('deleted'));
    });

    it('shows usage when no agentId', async () => {
      await soulDelete('');
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Usage'));
    });
  });

  describe('soulFeedback', () => {
    it('applies feedback', async () => {
      mockFetch.mockResolvedValueOnce(apiOk(null));
      await soulFeedback('soul-1', 'praise', 'Great job!');
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('Feedback (praise)'));
    });

    it('shows usage when missing args', async () => {
      await soulFeedback('', '', '');
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Usage'));
    });
  });

  describe('soulVersions', () => {
    it('lists versions', async () => {
      mockFetch.mockResolvedValueOnce(
        apiOk([{ version: 1, changelog: 'Initial', createdAt: '2026-01-01T00:00:00Z' }])
      );

      await soulVersions('soul-1');
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('v1'));
    });

    it('shows empty message', async () => {
      mockFetch.mockResolvedValueOnce(apiOk([]));
      await soulVersions('soul-1');
      expect(logSpy).toHaveBeenCalledWith(expect.stringContaining('No versions'));
    });

    it('shows usage when no agentId', async () => {
      await soulVersions('');
      expect(errorSpy).toHaveBeenCalledWith(expect.stringContaining('Usage'));
    });
  });

  // --------------------------------------------------------------------------
  // API error handling
  // --------------------------------------------------------------------------

  describe('API errors', () => {
    it('throws on non-ok response', async () => {
      mockFetch.mockResolvedValueOnce(apiErr(500));
      await expect(soulList()).rejects.toThrow(/Server error/);
    });
  });
});
