import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { getExecutionMode } from './execution-mode.js';

describe('execution-mode', () => {
  const savedEnv: Record<string, string | undefined> = {};
  const envKeys = [
    'EXECUTION_MODE',
    'LOCAL_EXEC_REQUIRE_APPROVAL',
    'LOCAL_EXEC_LANGUAGES',
    'LOCAL_EXEC_TIMEOUT',
    'LOCAL_EXEC_MAX_OUTPUT',
  ];

  beforeEach(() => {
    for (const key of envKeys) {
      savedEnv[key] = process.env[key];
      delete process.env[key];
    }
  });

  afterEach(() => {
    for (const key of envKeys) {
      if (savedEnv[key] === undefined) {
        delete process.env[key];
      } else {
        process.env[key] = savedEnv[key];
      }
    }
  });

  describe('getExecutionMode', () => {
    it('returns auto by default when EXECUTION_MODE is not set', () => {
      expect(getExecutionMode()).toBe('auto');
    });

    it('returns docker when EXECUTION_MODE is docker', () => {
      process.env.EXECUTION_MODE = 'docker';
      expect(getExecutionMode()).toBe('docker');
    });

    it('returns local when EXECUTION_MODE is local', () => {
      process.env.EXECUTION_MODE = 'local';
      expect(getExecutionMode()).toBe('local');
    });

    it('returns auto when EXECUTION_MODE is auto', () => {
      process.env.EXECUTION_MODE = 'auto';
      expect(getExecutionMode()).toBe('auto');
    });

    it('is case insensitive - DOCKER', () => {
      process.env.EXECUTION_MODE = 'DOCKER';
      expect(getExecutionMode()).toBe('docker');
    });

    it('is case insensitive - Local', () => {
      process.env.EXECUTION_MODE = 'Local';
      expect(getExecutionMode()).toBe('local');
    });

    it('is case insensitive - AUTO', () => {
      process.env.EXECUTION_MODE = 'AUTO';
      expect(getExecutionMode()).toBe('auto');
    });

    it('falls back to auto for unknown values', () => {
      process.env.EXECUTION_MODE = 'kubernetes';
      expect(getExecutionMode()).toBe('auto');
    });

    it('falls back to auto for empty string', () => {
      process.env.EXECUTION_MODE = '';
      expect(getExecutionMode()).toBe('auto');
    });

    it('falls back to auto for random string', () => {
      process.env.EXECUTION_MODE = 'sandbox';
      expect(getExecutionMode()).toBe('auto');
    });
  });
});
