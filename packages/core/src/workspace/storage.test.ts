import { describe, it, expect, vi, beforeEach } from 'vitest';
import { IsolatedStorage, StorageSecurityError, initializeStorage } from './storage.js';

// Mock node:fs
vi.mock('node:fs', () => ({
  promises: {
    mkdir: vi.fn().mockResolvedValue(undefined),
    readFile: vi.fn().mockResolvedValue('file content'),
    writeFile: vi.fn().mockResolvedValue(undefined),
    appendFile: vi.fn().mockResolvedValue(undefined),
    stat: vi.fn().mockResolvedValue({
      size: 100,
      isDirectory: () => false,
      mtime: new Date(),
      birthtime: new Date(),
    }),
    // Used by the symlink walk on every operation path and for per-entry
    // metadata while listing / sizing / cleaning (links are never followed).
    lstat: vi.fn(),
    readdir: vi.fn().mockResolvedValue([]),
    unlink: vi.fn().mockResolvedValue(undefined),
    rm: vi.fn().mockResolvedValue(undefined),
    rename: vi.fn().mockResolvedValue(undefined),
    copyFile: vi.fn().mockResolvedValue(undefined),
    access: vi.fn().mockResolvedValue(undefined),
  },
}));

// Mock node:crypto
vi.mock('node:crypto', () => ({
  createHash: vi.fn().mockReturnValue({
    update: vi.fn().mockReturnValue({
      digest: vi.fn().mockReturnValue('abcdef1234567890'),
    }),
  }),
}));

/** A non-symlink lstat result (the walk calls isSymbolicLink on it). */
const plainStat = (over: Record<string, unknown> = {}) =>
  ({
    size: 100,
    isDirectory: () => false,
    isSymbolicLink: () => false,
    mtime: new Date(),
    birthtime: new Date(),
    ...over,
  }) as never;

// ---------------------------------------------------------------------------
// StorageSecurityError
// ---------------------------------------------------------------------------
describe('StorageSecurityError', () => {
  it('has correct name and message', () => {
    const e = new StorageSecurityError('access denied');
    expect(e.name).toBe('StorageSecurityError');
    expect(e.message).toBe('access denied');
    expect(e).toBeInstanceOf(Error);
  });
});

// ---------------------------------------------------------------------------
// IsolatedStorage
// ---------------------------------------------------------------------------
describe('IsolatedStorage', () => {
  let storage: IsolatedStorage;
  let fsMock: typeof import('node:fs');

  beforeEach(async () => {
    vi.clearAllMocks();
    storage = new IsolatedStorage('/data/workspaces', 2);
    fsMock = await import('node:fs');
    vi.mocked(fsMock.promises.lstat).mockResolvedValue(plainStat({ size: 0 }));
  });

  // -------------------------------------------------------------------------
  // Path Validation
  // -------------------------------------------------------------------------
  describe('path validation', () => {
    it('allows valid paths within workspace', async () => {
      await expect(storage.readFile('user1', 'docs/file.txt')).resolves.toBeDefined();
    });

    it('rejects a path whose component is a symlink (planted link is not followed)', async () => {
      vi.mocked(fsMock.promises.lstat).mockImplementation(async (p) =>
        plainStat({ isSymbolicLink: () => String(p).endsWith('escape') })
      );
      await expect(storage.readFile('user1', 'escape/secret.txt')).rejects.toThrow(
        StorageSecurityError
      );
      expect(fsMock.promises.readFile).not.toHaveBeenCalled();
    });

    it('blocks path traversal attempts', async () => {
      await expect(storage.readFile('user1', '../../etc/passwd')).rejects.toThrow(
        StorageSecurityError
      );
      await expect(storage.readFile('user1', '../other-user/file.txt')).rejects.toThrow(
        StorageSecurityError
      );
    });

    it('blocks sibling-prefix workspace escapes', async () => {
      await expect(storage.readFile('user1', '../workspace-evil/secret.txt')).rejects.toThrow(
        StorageSecurityError
      );
    });

    it('blocks user path traversal during storage creation', async () => {
      await expect(storage.createUserStorage('../outside')).rejects.toThrow(StorageSecurityError);
    });
  });

  // -------------------------------------------------------------------------
  // User workspace paths
  // -------------------------------------------------------------------------
  describe('getUserWorkspacePath', () => {
    it('returns correct path', () => {
      const p = storage.getUserWorkspacePath('user1');
      expect(p).toContain('user1');
      expect(p).toContain('workspace');
    });
  });

  describe('getUserDataPath', () => {
    it('returns correct path', () => {
      const p = storage.getUserDataPath('user1');
      expect(p).toContain('user1');
      expect(p).toContain('data');
    });
  });

  // -------------------------------------------------------------------------
  // createUserStorage
  // -------------------------------------------------------------------------
  describe('createUserStorage', () => {
    it('creates directory structure', async () => {
      await storage.createUserStorage('user1');
      // mkdir called multiple times for workspace, data, projects, uploads, temp
      expect(fsMock.promises.mkdir).toHaveBeenCalled();
    });
  });

  // -------------------------------------------------------------------------
  // userStorageExists
  // -------------------------------------------------------------------------
  describe('userStorageExists', () => {
    it('returns true when workspace exists', async () => {
      vi.mocked(fsMock.promises.access).mockResolvedValue(undefined);
      expect(await storage.userStorageExists('user1')).toBe(true);
    });

    it('returns false when workspace does not exist', async () => {
      vi.mocked(fsMock.promises.access).mockRejectedValue(new Error('ENOENT'));
      expect(await storage.userStorageExists('user1')).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // User storage deletion
  // -------------------------------------------------------------------------
  describe('deleteUserStorage', () => {
    it('deletes user storage directory', async () => {
      await storage.deleteUserStorage('user1');
      expect(fsMock.promises.rm).toHaveBeenCalledWith(expect.stringContaining('user1'), {
        recursive: true,
        force: true,
      });
    });

    it('throws error for invalid user path', async () => {
      // Try to delete with path traversal attempt
      await expect(storage.deleteUserStorage('../etc')).rejects.toThrow(StorageSecurityError);
    });

    it('blocks sibling-prefix user storage deletion', async () => {
      await expect(storage.deleteUserStorage('../workspaces-evil')).rejects.toThrow(
        StorageSecurityError
      );
    });
  });

  // -------------------------------------------------------------------------
  // File operations
  // -------------------------------------------------------------------------
  describe('readFile', () => {
    it('reads file content', async () => {
      const content = await storage.readFile('user1', 'test.txt');
      expect(content).toBe('file content');
    });
  });

  describe('readBinaryFile', () => {
    it('reads binary content', async () => {
      const buf = Buffer.from('binary');
      vi.mocked(fsMock.promises.readFile).mockResolvedValue(buf);
      const content = await storage.readBinaryFile('user1', 'test.bin');
      expect(content).toEqual(buf);
    });
  });

  describe('writeFile', () => {
    it('writes file content', async () => {
      vi.mocked(fsMock.promises.readdir).mockResolvedValue([]);
      await storage.writeFile('user1', 'test.txt', 'hello');
      expect(fsMock.promises.writeFile).toHaveBeenCalled();
    });

    it('throws on quota exceeded', async () => {
      // Set up to report high usage
      vi.mocked(fsMock.promises.readdir).mockResolvedValue([
        { name: 'big.bin', isDirectory: () => false } as never,
      ]);
      vi.mocked(fsMock.promises.lstat).mockResolvedValue(
        plainStat({ size: 3 * 1024 * 1024 * 1024 }) // 3 GB
      );

      await expect(storage.writeFile('user1', 'test.txt', 'hello')).rejects.toThrow(
        StorageSecurityError
      );
    });
  });

  describe('appendFile', () => {
    it('appends content to file', async () => {
      vi.mocked(fsMock.promises.readdir).mockResolvedValue([]);
      await storage.appendFile('user1', 'log.txt', 'new line');
      expect(fsMock.promises.appendFile).toHaveBeenCalled();
    });

    it('throws error when storage quota exceeded on append', async () => {
      // Mock usage to be at limit
      vi.mocked(fsMock.promises.readdir).mockResolvedValue([
        { name: 'largefile.bin', isDirectory: () => false } as never,
      ]);
      vi.mocked(fsMock.promises.lstat).mockResolvedValue(
        plainStat({ size: 1024 * 1024 * 1024 * 2 }) // 2GB - at limit
      );

      // Try to append content when already at quota
      await expect(storage.appendFile('user1', 'log.txt', 'more content')).rejects.toThrow(
        'Storage quota exceeded'
      );
    });
  });

  describe('deleteFile', () => {
    it('deletes a file', async () => {
      vi.mocked(fsMock.promises.stat).mockResolvedValue({
        size: 100,
        isDirectory: () => false,
        mtime: new Date(),
        birthtime: new Date(),
      } as never);
      await storage.deleteFile('user1', 'test.txt');
      expect(fsMock.promises.unlink).toHaveBeenCalled();
    });

    it('deletes a directory recursively', async () => {
      vi.mocked(fsMock.promises.stat).mockResolvedValue({
        size: 0,
        isDirectory: () => true,
        mtime: new Date(),
        birthtime: new Date(),
      } as never);
      await storage.deleteFile('user1', 'somedir');
      expect(fsMock.promises.rm).toHaveBeenCalled();
    });
  });

  describe('copyFile', () => {
    it('copies file within workspace', async () => {
      vi.mocked(fsMock.promises.readdir).mockResolvedValue([]);
      vi.mocked(fsMock.promises.stat).mockResolvedValue({
        size: 100,
        isDirectory: () => false,
        mtime: new Date(),
        birthtime: new Date(),
      } as never);
      await storage.copyFile('user1', 'a.txt', 'b.txt');
      expect(fsMock.promises.copyFile).toHaveBeenCalled();
    });

    it('throws error when storage quota exceeded', async () => {
      // Mock usage to be near limit
      vi.mocked(fsMock.promises.readdir).mockResolvedValue([
        { name: 'existing.txt', isDirectory: () => false } as never,
      ]);
      vi.mocked(fsMock.promises.stat).mockResolvedValueOnce({
        size: 1024 * 1024 * 1024 * 2, // 2GB source file
        isDirectory: () => false,
        mtime: new Date(),
        birthtime: new Date(),
      } as never);
      vi.mocked(fsMock.promises.lstat).mockImplementation(async (p) =>
        String(p).endsWith('existing.txt')
          ? plainStat({ size: 1024 * 1024 * 1024 * 2 }) // Another 2GB in usage
          : plainStat({ size: 0 })
      );

      await expect(storage.copyFile('user1', 'large.txt', 'copy.txt')).rejects.toThrow(
        'Storage quota exceeded'
      );
    });
  });

  describe('moveFile', () => {
    it('moves file within workspace', async () => {
      await storage.moveFile('user1', 'a.txt', 'b.txt');
      expect(fsMock.promises.rename).toHaveBeenCalled();
    });
  });

  describe('createDirectory', () => {
    it('creates directory', async () => {
      await storage.createDirectory('user1', 'new-dir');
      expect(fsMock.promises.mkdir).toHaveBeenCalled();
    });
  });

  describe('listFiles', () => {
    it('lists files in directory', async () => {
      vi.mocked(fsMock.promises.readdir).mockResolvedValue([
        { name: 'file1.txt', isDirectory: () => false, isFile: () => true } as never,
        { name: 'file2.txt', isDirectory: () => false, isFile: () => true } as never,
      ]);
      vi.mocked(fsMock.promises.stat).mockResolvedValue({
        size: 100,
        isDirectory: () => false,
        mtime: new Date('2024-01-01'),
        birthtime: new Date('2024-01-01'),
      } as never);

      const files = await storage.listFiles('user1', '.');
      expect(files).toHaveLength(2);
      expect(files[0]?.name).toBe('file1.txt');
      expect(files[1]?.name).toBe('file2.txt');
    });

    it('lists files recursively', async () => {
      const dirEntry = { name: 'subdir', isDirectory: () => true, isFile: () => false } as never;
      const fileEntry = { name: 'file.txt', isDirectory: () => false, isFile: () => true } as never;

      // First call returns directory, second returns file in subdirectory
      vi.mocked(fsMock.promises.readdir)
        .mockResolvedValueOnce([dirEntry])
        .mockResolvedValueOnce([fileEntry]);

      vi.mocked(fsMock.promises.stat).mockResolvedValue({
        size: 100,
        isDirectory: () => false,
        mtime: new Date('2024-01-01'),
        birthtime: new Date('2024-01-01'),
      } as never);

      const files = await storage.listFiles('user1', '.', true);
      expect(files.length).toBeGreaterThan(0);
    });

    it('skips files that cannot be stat', async () => {
      vi.mocked(fsMock.promises.readdir).mockResolvedValue([
        { name: 'readable.txt', isDirectory: () => false, isFile: () => true } as never,
        { name: 'unreadable.txt', isDirectory: () => false, isFile: () => true } as never,
      ]);
      vi.mocked(fsMock.promises.lstat).mockImplementation(async (p) => {
        if (String(p).endsWith('unreadable.txt')) throw new Error('Permission denied');
        return plainStat({ mtime: new Date('2024-01-01'), birthtime: new Date('2024-01-01') });
      });

      const files = await storage.listFiles('user1', '.');
      expect(files).toHaveLength(1);
      expect(files[0]?.name).toBe('readable.txt');
    });
  });

  describe('fileExists', () => {
    it('returns true when file exists', async () => {
      vi.mocked(fsMock.promises.access).mockResolvedValue(undefined);
      expect(await storage.fileExists('user1', 'test.txt')).toBe(true);
    });

    it('returns false when file does not exist', async () => {
      vi.mocked(fsMock.promises.access).mockRejectedValue(new Error('ENOENT'));
      expect(await storage.fileExists('user1', 'missing.txt')).toBe(false);
    });
  });

  describe('getFileInfo', () => {
    it('returns file metadata', async () => {
      vi.mocked(fsMock.promises.stat).mockResolvedValue({
        size: 256,
        isDirectory: () => false,
        mtime: new Date('2024-01-01'),
        birthtime: new Date('2024-01-01'),
      } as never);

      const info = await storage.getFileInfo('user1', 'test.txt');
      expect(info.name).toBe('test.txt');
      expect(info.size).toBe(256);
      expect(info.isDirectory).toBe(false);
    });
  });

  // -------------------------------------------------------------------------
  // Storage usage
  // -------------------------------------------------------------------------
  describe('getStorageUsage', () => {
    it('returns usage stats', async () => {
      vi.mocked(fsMock.promises.readdir).mockResolvedValue([]);
      const usage = await storage.getStorageUsage('user1');
      expect(usage.usedBytes).toBe(0);
      expect(usage.quotaBytes).toBe(2 * 1024 * 1024 * 1024);
      expect(usage.fileCount).toBe(0);
    });

    it('calculates size from files', async () => {
      vi.mocked(fsMock.promises.readdir).mockResolvedValue([
        { name: 'file1.txt', isDirectory: () => false } as never,
        { name: 'file2.txt', isDirectory: () => false } as never,
      ]);
      vi.mocked(fsMock.promises.lstat).mockResolvedValue(plainStat({ size: 1000 }));

      const usage = await storage.getStorageUsage('user1');
      expect(usage.usedBytes).toBe(2000);
      expect(usage.fileCount).toBe(2);
    });

    it('recursively calculates size from directories', async () => {
      const dirEntry = { name: 'subdir', isDirectory: () => true } as never;
      const fileEntry = { name: 'file.txt', isDirectory: () => false } as never;

      // First call returns directory, second call returns files in subdirectory
      vi.mocked(fsMock.promises.readdir)
        .mockResolvedValueOnce([dirEntry])
        .mockResolvedValueOnce([fileEntry]);

      vi.mocked(fsMock.promises.lstat).mockResolvedValue(plainStat({ size: 500 }));

      const usage = await storage.getStorageUsage('user1');
      expect(usage.usedBytes).toBe(500);
      expect(usage.fileCount).toBe(1);
    });

    it('skips files that cannot be stat', async () => {
      vi.mocked(fsMock.promises.readdir).mockResolvedValue([
        { name: 'readable.txt', isDirectory: () => false } as never,
        { name: 'unreadable.txt', isDirectory: () => false } as never,
      ]);
      vi.mocked(fsMock.promises.lstat).mockImplementation(async (p) => {
        if (String(p).endsWith('unreadable.txt')) throw new Error('Permission denied');
        return plainStat({ size: 1000 });
      });

      const usage = await storage.getStorageUsage('user1');
      expect(usage.usedBytes).toBe(1000);
      expect(usage.fileCount).toBe(1);
    });

    it('handles missing directory gracefully', async () => {
      vi.mocked(fsMock.promises.readdir).mockRejectedValue(new Error('ENOENT'));

      const usage = await storage.getStorageUsage('user1');
      expect(usage.usedBytes).toBe(0);
      expect(usage.fileCount).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // cleanupTempFiles
  // -------------------------------------------------------------------------
  describe('cleanupTempFiles', () => {
    it('removes old temp files', async () => {
      const oldDate = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
      vi.mocked(fsMock.promises.readdir).mockResolvedValue([
        { name: 'old.tmp', isDirectory: () => false } as never,
      ]);
      vi.mocked(fsMock.promises.lstat).mockResolvedValue(
        plainStat({ size: 10, mtime: oldDate, birthtime: oldDate })
      );

      const cleaned = await storage.cleanupTempFiles('user1', 24 * 60 * 60 * 1000);
      expect(cleaned).toBe(1);
    });

    it('removes old temp directories recursively', async () => {
      const oldDate = new Date(Date.now() - 2 * 24 * 60 * 60 * 1000);
      vi.mocked(fsMock.promises.readdir).mockResolvedValue([
        { name: 'old_dir', isDirectory: () => true } as never,
      ]);
      vi.mocked(fsMock.promises.lstat).mockResolvedValue(
        plainStat({ isDirectory: () => true, mtime: oldDate, birthtime: oldDate })
      );

      const cleaned = await storage.cleanupTempFiles('user1', 24 * 60 * 60 * 1000);
      expect(cleaned).toBe(1);
      expect(fsMock.promises.rm).toHaveBeenCalledWith(expect.any(String), { recursive: true });
    });

    it('handles missing temp directory gracefully', async () => {
      vi.mocked(fsMock.promises.readdir).mockRejectedValue(new Error('ENOENT'));
      const cleaned = await storage.cleanupTempFiles('user1');
      expect(cleaned).toBe(0);
    });

    it('skips files that cannot be processed', async () => {
      vi.mocked(fsMock.promises.readdir).mockResolvedValue([
        { name: 'problematic.tmp', isDirectory: () => false } as never,
      ]);
      vi.mocked(fsMock.promises.lstat).mockImplementation(async (p) => {
        if (String(p).endsWith('problematic.tmp')) throw new Error('Permission denied');
        return plainStat();
      });

      const cleaned = await storage.cleanupTempFiles('user1', 24 * 60 * 60 * 1000);
      expect(cleaned).toBe(0);
    });
  });

  // -------------------------------------------------------------------------
  // getFileHash
  // -------------------------------------------------------------------------
  describe('getFileHash', () => {
    it('returns hash of file content', async () => {
      const buf = Buffer.from('test content');
      vi.mocked(fsMock.promises.readFile).mockResolvedValue(buf);
      const hash = await storage.getFileHash('user1', 'test.txt');
      expect(hash).toBe('abcdef1234567890');
    });
  });
});

// ---------------------------------------------------------------------------
// Singleton functions
// ---------------------------------------------------------------------------
describe('getStorage', () => {
  it('returns an IsolatedStorage instance', () => {
    const s = initializeStorage('/tmp/test-storage', 1);
    expect(s).toBeInstanceOf(IsolatedStorage);
  });

  it('initializes with custom base path', () => {
    const s = initializeStorage('/custom/path', 5);
    expect(s).toBeInstanceOf(IsolatedStorage);
  });

  it('initializes with custom max storage', () => {
    const s = initializeStorage('/tmp/test', 10);
    expect(s).toBeInstanceOf(IsolatedStorage);
  });
});
