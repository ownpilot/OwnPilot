/**
 * WhatsApp Session Store Tests
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const { mockMkdir, mockRm, mockExistsSync, mockUseMultiFileAuthState, mockGetDataPath } =
  vi.hoisted(() => ({
    mockMkdir: vi.fn(),
    mockRm: vi.fn(),
    mockExistsSync: vi.fn(),
    mockUseMultiFileAuthState: vi.fn(),
    mockGetDataPath: vi.fn(() => '/app-data'),
  }));

vi.mock('node:fs/promises', () => ({
  mkdir: mockMkdir,
  rm: mockRm,
}));

vi.mock('node:fs', () => ({
  existsSync: mockExistsSync,
}));

vi.mock('@whiskeysockets/baileys', () => ({
  useMultiFileAuthState: mockUseMultiFileAuthState,
}));

vi.mock('../../../paths/index.js', () => ({
  getDataPath: mockGetDataPath,
}));

vi.mock('../../../services/log.js', () => ({
  getLog: vi.fn(() => ({ info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() })),
}));

import { getSessionDir, clearSession } from './session-store.js';

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('getSessionDir', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetDataPath.mockReturnValue('/app-data');
  });

  it('returns path under app-data/whatsapp-sessions', () => {
    const dir = getSessionDir('my-plugin');
    expect(dir).toContain('whatsapp-sessions');
    expect(dir).toContain('my-plugin');
  });

  it('sanitizes pluginId (replaces unsafe chars with _)', () => {
    const dir = getSessionDir('plugin/id:with?special*chars');
    // The sanitized pluginId segment should not contain unsafe chars
    const lastSegment = dir.split(/[/\\]/).pop()!;
    expect(lastSegment).not.toContain('?');
    expect(lastSegment).not.toContain('*');
    expect(lastSegment).not.toContain('/');
    expect(lastSegment).not.toContain(':');
    expect(lastSegment).toBe('plugin_id_with_special_chars');
  });

  it('allows alphanumeric and safe chars unchanged', () => {
    const dir = getSessionDir('plugin-1.2_3');
    expect(dir).toContain('plugin-1.2_3');
  });
});

describe('clearSession', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGetDataPath.mockReturnValue('/app-data');
    mockRm.mockResolvedValue(undefined);
  });

  it('removes session directory when it exists', async () => {
    mockExistsSync.mockReturnValue(true);
    await clearSession('my-plugin');
    expect(mockRm).toHaveBeenCalledWith(expect.stringContaining('my-plugin'), {
      recursive: true,
      force: true,
    });
  });

  it('does nothing when session directory does not exist', async () => {
    mockExistsSync.mockReturnValue(false);
    await clearSession('my-plugin');
    expect(mockRm).not.toHaveBeenCalled();
  });
});
