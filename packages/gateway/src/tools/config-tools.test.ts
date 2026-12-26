/**
 * Config Tools Tests
 *
 * Tests the executeConfigTool function and CONFIG_TOOLS definitions,
 * including list, get (with secret masking), and set operations.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mocks
// ---------------------------------------------------------------------------

const mockConfigServicesRepo = {
  list: vi.fn(() => []),
  getByName: vi.fn(),
  getEntries: vi.fn(() => []),
  getDefaultEntry: vi.fn(),
  getEntryByLabel: vi.fn(),
  createEntry: vi.fn(),
  updateEntry: vi.fn(),
};

vi.mock('../db/repositories/config-services.js', () => ({
  configServicesRepo: {
    list: (...args: unknown[]) => mockConfigServicesRepo.list(...args),
    getByName: (...args: unknown[]) => mockConfigServicesRepo.getByName(...args),
    getEntries: (...args: unknown[]) => mockConfigServicesRepo.getEntries(...args),
    getDefaultEntry: (...args: unknown[]) => mockConfigServicesRepo.getDefaultEntry(...args),
    getEntryByLabel: (...args: unknown[]) => mockConfigServicesRepo.getEntryByLabel(...args),
    createEntry: (...args: unknown[]) => mockConfigServicesRepo.createEntry(...args),
    updateEntry: (...args: unknown[]) => mockConfigServicesRepo.updateEntry(...args),
  },
}));

// Keep the real sync SSRF check (isBlockedUrl) but make the DNS-resolving check
// (isPrivateUrlAsync) deterministic + offline-safe: default to "public" so
// public-host tests pass without a real DNS lookup; tests that exercise the
// DNS-rebind gate override it per-case.
const mockIsPrivateUrlAsync = vi.fn(async () => false);
vi.mock('../utils/ssrf.js', async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  isPrivateUrlAsync: (...args: unknown[]) => mockIsPrivateUrlAsync(...args),
}));

import { CONFIG_TOOLS, executeConfigTool } from './config-tools.js';

// Type helpers for accessing dynamic result shapes in tests
interface ServiceListResult {
  services: Array<Record<string, unknown>>;
  configured: number;
  unconfigured: number;
}
interface ServiceDetailResult {
  service: Record<string, unknown>;
  schema: unknown[];
  configured: boolean;
  entries: Array<{ data: Record<string, unknown> }>;
}
interface SetEntryResult {
  action: string;
}

// ---------------------------------------------------------------------------
// Tests
// ---------------------------------------------------------------------------

describe('Config Tools', () => {
  beforeEach(() => {
    vi.resetAllMocks();
    mockConfigServicesRepo.list.mockReturnValue([]);
    mockConfigServicesRepo.getEntries.mockReturnValue([]);
    mockConfigServicesRepo.getDefaultEntry.mockReturnValue(null);
    mockConfigServicesRepo.getEntryByLabel.mockReturnValue(null);
    mockIsPrivateUrlAsync.mockResolvedValue(false);
  });

  // ========================================================================
  // CONFIG_TOOLS definitions
  // ========================================================================

  describe('CONFIG_TOOLS', () => {
    it('exports 3 tool definitions', () => {
      expect(CONFIG_TOOLS).toHaveLength(3);
    });

    it('all tools have required fields', () => {
      for (const tool of CONFIG_TOOLS) {
        expect(tool.name).toBeTruthy();
        expect(tool.description).toBeTruthy();
        expect(tool.parameters).toBeDefined();
      }
    });

    it('contains expected tool names', () => {
      const names = CONFIG_TOOLS.map((t) => t.name);
      expect(names).toContain('config_list_services');
      expect(names).toContain('config_get_service');
      expect(names).toContain('config_set_entry');
    });
  });

  // ========================================================================
  // config_list_services
  // ========================================================================

  describe('config_list_services', () => {
    it('returns services with configuration status', async () => {
      mockConfigServicesRepo.list.mockReturnValue([
        {
          name: 'deepl',
          displayName: 'DeepL',
          category: 'translation',
          multiEntry: false,
          requiredBy: [],
        },
        {
          name: 'smtp',
          displayName: 'SMTP',
          category: 'email',
          multiEntry: true,
          requiredBy: [{ type: 'tool', name: 'send_email' }],
        },
      ]);
      // deepl: has configured entry
      mockConfigServicesRepo.getEntries
        .mockReturnValueOnce([{ data: { api_key: 'abc123' } }])
        // smtp: no entries
        .mockReturnValueOnce([]);

      const result = await executeConfigTool('config_list_services', {});

      expect(result.success).toBe(true);
      const { services, configured, unconfigured } = result.result as ServiceListResult;
      expect(services).toHaveLength(2);
      expect(services[0].name).toBe('deepl');
      expect(services[0].configured).toBe(true);
      expect(services[1].name).toBe('smtp');
      expect(services[1].configured).toBe(false);
      expect(configured).toBe(1);
      expect(unconfigured).toBe(1);
    });

    it('filters by category', async () => {
      mockConfigServicesRepo.list.mockReturnValue([]);

      await executeConfigTool('config_list_services', { category: 'ai' });

      expect(mockConfigServicesRepo.list).toHaveBeenCalledWith('ai');
    });

    it('treats empty/null data values as not configured', async () => {
      mockConfigServicesRepo.list.mockReturnValue([
        { name: 'svc', displayName: 'Svc', category: 'test', multiEntry: false, requiredBy: [] },
      ]);
      mockConfigServicesRepo.getEntries.mockReturnValue([
        { data: { api_key: '', base_url: null } },
      ]);

      const result = await executeConfigTool('config_list_services', {});

      const { services } = result.result as ServiceListResult;
      expect(services[0].configured).toBe(false);
    });

    it('does not count inactive entries as configured', async () => {
      mockConfigServicesRepo.list.mockReturnValue([
        { name: 'svc', displayName: 'Svc', category: 'test', multiEntry: false, requiredBy: [] },
      ]);
      mockConfigServicesRepo.getEntries.mockReturnValue([
        { isActive: false, data: { api_key: 'abc123' } },
      ]);

      const result = await executeConfigTool('config_list_services', {});

      const { services, configured, unconfigured } = result.result as ServiceListResult;
      expect(services[0].configured).toBe(false);
      expect(configured).toBe(0);
      expect(unconfigured).toBe(1);
    });

    it('formats requiredBy correctly', async () => {
      mockConfigServicesRepo.list.mockReturnValue([
        {
          name: 'svc',
          displayName: 'Svc',
          category: 'test',
          multiEntry: false,
          requiredBy: [{ type: 'tool', name: 'my_tool' }],
        },
      ]);
      mockConfigServicesRepo.getEntries.mockReturnValue([]);

      const result = await executeConfigTool('config_list_services', {});

      const { services } = result.result as ServiceListResult;
      expect(services[0].requiredBy).toEqual(['tool:my_tool']);
    });
  });

  // ========================================================================
  // config_get_service
  // ========================================================================

  describe('config_get_service', () => {
    it('returns service details with schema and entries', async () => {
      mockConfigServicesRepo.getByName.mockReturnValue({
        name: 'deepl',
        displayName: 'DeepL',
        category: 'translation',
        description: 'DeepL translation',
        docsUrl: 'https://deepl.com',
        multiEntry: false,
        configSchema: [
          { name: 'api_key', label: 'API Key', type: 'secret', required: true },
          {
            name: 'base_url',
            label: 'Base URL',
            type: 'text',
            required: false,
            defaultValue: 'https://api.deepl.com',
          },
        ],
      });
      mockConfigServicesRepo.getEntries.mockReturnValue([
        {
          id: 'e1',
          label: 'Default',
          isDefault: true,
          isActive: true,
          data: { api_key: 'sk-123456789abcdef', base_url: 'https://api.deepl.com' },
        },
      ]);

      const result = await executeConfigTool('config_get_service', { service: 'deepl' });

      expect(result.success).toBe(true);
      const content = result.result as ServiceDetailResult;
      expect(content.service.name).toBe('deepl');
      expect(content.schema).toHaveLength(2);
      expect(content.configured).toBe(true);

      // Secret field should be masked
      const entry = content.entries[0];
      expect(entry.data.api_key).toBe('sk-1...cdef');
      // Non-secret field should be plain
      expect(entry.data.base_url).toBe('https://api.deepl.com');
    });

    it('returns error for unknown service', async () => {
      mockConfigServicesRepo.getByName.mockReturnValue(null);

      const result = await executeConfigTool('config_get_service', { service: 'nonexistent' });

      expect(result.success).toBe(false);
      expect(result.error).toContain('Service not found');
    });

    it('does not mask empty secret fields', async () => {
      mockConfigServicesRepo.getByName.mockReturnValue({
        name: 'svc',
        displayName: 'Svc',
        category: 'test',
        configSchema: [{ name: 'api_key', label: 'API Key', type: 'secret', required: true }],
      });
      mockConfigServicesRepo.getEntries.mockReturnValue([
        { id: 'e1', label: 'Default', isDefault: true, isActive: true, data: { api_key: '' } },
      ]);

      const result = await executeConfigTool('config_get_service', { service: 'svc' });

      const entry = (result.result as ServiceDetailResult).entries[0];
      expect(entry.data.api_key).toBe('');
    });

    it('does not mark a service configured when only inactive entries have data', async () => {
      mockConfigServicesRepo.getByName.mockReturnValue({
        name: 'svc',
        displayName: 'Svc',
        category: 'test',
        configSchema: [{ name: 'api_key', label: 'API Key', type: 'secret', required: true }],
      });
      mockConfigServicesRepo.getEntries.mockReturnValue([
        {
          id: 'e1',
          label: 'Default',
          isDefault: true,
          isActive: false,
          data: { api_key: 'secret-key' },
        },
      ]);

      const result = await executeConfigTool('config_get_service', { service: 'svc' });

      expect((result.result as ServiceDetailResult).configured).toBe(false);
    });
  });

  // ========================================================================
  // config_set_entry
  // ========================================================================

  describe('config_set_entry', () => {
    it('leaves the programs that the gateway runs to the user', async () => {
      mockConfigServicesRepo.getByName.mockReturnValue({ name: 'audio_service', configSchema: [] });
      const result = await executeConfigTool('config_set_entry', {
        service: 'audio_service',
        data: { local_tts_command: 'calc.exe' },
      });
      expect(result.success).toBe(false);
      expect(String(result.error)).toContain('Only the user can set local_tts_command');
    });

    it('blocks setting a URL field to a private/internal address (SSRF)', async () => {
      mockConfigServicesRepo.getByName.mockReturnValue({
        name: 'openai',
        configSchema: [
          { name: 'api_key', label: 'API Key', type: 'secret', required: true },
          { name: 'base_url', label: 'Base URL', type: 'text', required: false },
        ],
      });

      const result = await executeConfigTool('config_set_entry', {
        service: 'openai',
        data: { base_url: 'http://169.254.169.254/latest/meta-data' },
      });

      expect(result.success).toBe(false);
      expect(String(result.error)).toContain('private/internal address');
      expect(mockConfigServicesRepo.createEntry).not.toHaveBeenCalled();
    });

    it('still allows setting a URL field to a public address', async () => {
      mockConfigServicesRepo.getByName.mockReturnValue({
        name: 'deepl',
        configSchema: [
          { name: 'api_key', label: 'API Key', type: 'secret', required: true },
          { name: 'base_url', label: 'Base URL', type: 'text', required: false },
        ],
      });
      mockConfigServicesRepo.getDefaultEntry.mockReturnValue(null);
      mockConfigServicesRepo.createEntry.mockResolvedValue({ id: 'e', label: 'Default' });

      const result = await executeConfigTool('config_set_entry', {
        service: 'deepl',
        data: { api_key: 'k', base_url: 'https://api.deepl.com' },
      });

      expect(result.success).toBe(true);
    });

    it('blocks a URL field whose hostname resolves to a private address (DNS rebind)', async () => {
      // Regression for F530: the sync isBlockedUrl() check never resolves DNS,
      // so a public-looking hostname that resolves to an internal IP must still
      // be rejected via the DNS-aware isPrivateUrlAsync() check.
      mockConfigServicesRepo.getByName.mockReturnValue({
        name: 'image_generation',
        configSchema: [{ name: 'base_url', label: 'Base URL', type: 'url', required: false }],
      });
      mockConfigServicesRepo.getDefaultEntry.mockReturnValue(null);
      mockConfigServicesRepo.createEntry.mockResolvedValue({ id: 'e', label: 'Default' });
      // Host is not a literal private IP (passes isBlockedUrl) but resolves private.
      mockIsPrivateUrlAsync.mockResolvedValue(true);

      const result = await executeConfigTool('config_set_entry', {
        service: 'image_generation',
        data: { base_url: 'http://rebind-private.example/v1' },
      });

      expect(result.success).toBe(false);
      expect(String(result.error)).toContain('private/internal address');
      expect(mockConfigServicesRepo.createEntry).not.toHaveBeenCalled();
    });

    it('creates new entry when none exists', async () => {
      mockConfigServicesRepo.getByName.mockReturnValue({
        name: 'deepl',
        configSchema: [{ name: 'api_key', label: 'API Key', type: 'secret', required: true }],
      });
      mockConfigServicesRepo.getDefaultEntry.mockReturnValue(null);
      mockConfigServicesRepo.createEntry.mockResolvedValue({
        id: 'new-entry',
        label: 'Default',
      });

      const result = await executeConfigTool('config_set_entry', {
        service: 'deepl',
        data: { api_key: 'sk-new-key' },
      });

      expect(result.success).toBe(true);
      expect((result.result as SetEntryResult).action).toBe('created');
      expect(mockConfigServicesRepo.createEntry).toHaveBeenCalledWith('deepl', {
        data: { api_key: 'sk-new-key' },
        label: 'Default',
        isDefault: true,
      });
    });

    it('normalizes typed fields before creating an entry', async () => {
      mockConfigServicesRepo.getByName.mockReturnValue({
        name: 'svc',
        configSchema: [
          { name: 'endpoint', label: 'Endpoint', type: 'url' },
          { name: 'timeout', label: 'Timeout', type: 'number' },
          { name: 'metadata', label: 'Metadata', type: 'json' },
        ],
      });
      mockConfigServicesRepo.createEntry.mockResolvedValue({
        id: 'new-entry',
        label: 'Default',
      });

      const result = await executeConfigTool('config_set_entry', {
        service: 'svc',
        data: {
          endpoint: 'https://example.com',
          timeout: '30',
          metadata: '{"region":"tr"}',
        },
      });

      expect(result.success).toBe(true);
      expect(mockConfigServicesRepo.createEntry).toHaveBeenCalledWith('svc', {
        data: {
          endpoint: 'https://example.com',
          timeout: 30,
          metadata: { region: 'tr' },
        },
        label: 'Default',
        isDefault: true,
      });
    });

    it('returns error for invalid typed fields', async () => {
      mockConfigServicesRepo.getByName.mockReturnValue({
        name: 'svc',
        configSchema: [
          { name: 'endpoint', label: 'Endpoint', type: 'url' },
          { name: 'timeout', label: 'Timeout', type: 'number' },
        ],
      });

      const result = await executeConfigTool('config_set_entry', {
        service: 'svc',
        data: { endpoint: 'not-a-url', timeout: 'slow' },
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('Invalid fields');
      expect(result.error).toContain('Endpoint');
      expect(result.error).toContain('Timeout');
      expect(mockConfigServicesRepo.createEntry).not.toHaveBeenCalled();
      expect(mockConfigServicesRepo.updateEntry).not.toHaveBeenCalled();
    });

    it('updates existing default entry', async () => {
      mockConfigServicesRepo.getByName.mockReturnValue({
        name: 'deepl',
        configSchema: [
          { name: 'api_key', label: 'API Key', type: 'secret', required: true },
          { name: 'base_url', label: 'Base URL', type: 'text', required: false },
        ],
      });
      mockConfigServicesRepo.getDefaultEntry.mockReturnValue({
        id: 'existing-entry',
        label: 'Default',
        data: { api_key: 'old-key', base_url: 'https://old.api.com' },
      });

      const result = await executeConfigTool('config_set_entry', {
        service: 'deepl',
        data: { api_key: 'new-key' },
      });

      expect(result.success).toBe(true);
      expect((result.result as SetEntryResult).action).toBe('updated');
      expect(mockConfigServicesRepo.updateEntry).toHaveBeenCalledWith(
        'existing-entry',
        expect.objectContaining({
          data: { api_key: 'new-key', base_url: 'https://old.api.com' },
        })
      );
    });

    it('uses label to find entry for multi-entry services', async () => {
      mockConfigServicesRepo.getByName.mockReturnValue({
        name: 'smtp',
        configSchema: [{ name: 'host', label: 'Host', type: 'text', required: true }],
      });
      mockConfigServicesRepo.getEntryByLabel.mockReturnValue({
        id: 'labeled-entry',
        label: 'Work',
        data: { host: 'smtp.work.com' },
      });

      const result = await executeConfigTool('config_set_entry', {
        service: 'smtp',
        data: { host: 'smtp.new-work.com' },
        label: 'Work',
      });

      expect(result.success).toBe(true);
      expect(mockConfigServicesRepo.getEntryByLabel).toHaveBeenCalledWith('smtp', 'Work');
      expect(mockConfigServicesRepo.updateEntry).toHaveBeenCalled();
    });

    it('strips masked secret values from update', async () => {
      mockConfigServicesRepo.getByName.mockReturnValue({
        name: 'deepl',
        configSchema: [
          { name: 'api_key', label: 'API Key', type: 'secret', required: true },
          { name: 'base_url', label: 'Base URL', type: 'text', required: false },
        ],
      });
      mockConfigServicesRepo.getDefaultEntry.mockReturnValue({
        id: 'e1',
        label: 'Default',
        data: { api_key: 'real-secret-key', base_url: 'https://api.deepl.com' },
      });

      const result = await executeConfigTool('config_set_entry', {
        service: 'deepl',
        data: { api_key: '****', base_url: 'https://new.api.com' },
      });

      expect(result.success).toBe(true);
      // masked value "****" should be dropped, original preserved
      expect(mockConfigServicesRepo.updateEntry).toHaveBeenCalledWith(
        'e1',
        expect.objectContaining({
          data: { api_key: 'real-secret-key', base_url: 'https://new.api.com' },
        })
      );
    });

    it('returns error when required field is absent on create', async () => {
      mockConfigServicesRepo.getByName.mockReturnValue({
        name: 'deepl',
        configSchema: [{ name: 'api_key', label: 'API Key', type: 'secret', required: true }],
      });
      mockConfigServicesRepo.getDefaultEntry.mockReturnValue(null);

      // Omit the required 'api_key' field
      const result = await executeConfigTool('config_set_entry', {
        service: 'deepl',
        data: { some_other_field: 'value' },
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('Missing required fields: api_key (API Key)');
      expect(mockConfigServicesRepo.createEntry).not.toHaveBeenCalled();
    });

    it('allows partial updates when existing data satisfies required fields', async () => {
      mockConfigServicesRepo.getByName.mockReturnValue({
        name: 'deepl',
        configSchema: [
          { name: 'api_key', label: 'API Key', type: 'secret', required: true },
          { name: 'base_url', label: 'Base URL', type: 'text', required: false },
        ],
      });
      mockConfigServicesRepo.getDefaultEntry.mockReturnValue({
        id: 'e1',
        label: 'Default',
        data: { api_key: 'real-key', base_url: 'https://old.example' },
      });

      const result = await executeConfigTool('config_set_entry', {
        service: 'deepl',
        data: { base_url: 'https://new.example' },
      });

      expect(result.success).toBe(true);
      expect(mockConfigServicesRepo.updateEntry).toHaveBeenCalledWith(
        'e1',
        expect.objectContaining({
          data: { api_key: 'real-key', base_url: 'https://new.example' },
        })
      );
    });

    it('returns error for invalid data param', async () => {
      const result = await executeConfigTool('config_set_entry', {
        service: 'deepl',
        data: 'not-an-object',
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('must be an object');
    });

    it('returns error for unknown service', async () => {
      mockConfigServicesRepo.getByName.mockReturnValue(null);

      const result = await executeConfigTool('config_set_entry', {
        service: 'nonexistent',
        data: { key: 'value' },
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('Service not found');
    });

    it('handles save error gracefully', async () => {
      mockConfigServicesRepo.getByName.mockReturnValue({
        name: 'deepl',
        configSchema: [],
      });
      mockConfigServicesRepo.getDefaultEntry.mockReturnValue(null);
      mockConfigServicesRepo.createEntry.mockRejectedValue(new Error('DB write failed'));

      const result = await executeConfigTool('config_set_entry', {
        service: 'deepl',
        data: { key: 'value' },
      });

      expect(result.success).toBe(false);
      expect(result.error).toContain('DB write failed');
    });
  });

  // ========================================================================
  // Unknown tool
  // ========================================================================

  describe('unknown tool', () => {
    it('returns error for unknown tool name', async () => {
      const result = await executeConfigTool('nonexistent_tool', {});

      expect(result.success).toBe(false);
      expect(result.error).toContain('Unknown config tool');
    });
  });

  describe('outer catch handler (line 310)', () => {
    it('returns error when unexpected exception is thrown by inner tool', async () => {
      // getByName throws synchronously — not caught by inner try/catch
      mockConfigServicesRepo.getByName.mockImplementation(() => {
        throw new Error('Unexpected DB failure');
      });

      const result = await executeConfigTool('config_get_service', { service: 'any' });

      expect(result.success).toBe(false);
      expect(result.error).toContain('Unexpected DB failure');
    });
  });
});

describe('workflowUsable flag', () => {
  it('all config tools are marked workflowUsable: false', () => {
    for (const def of CONFIG_TOOLS) {
      expect(def.workflowUsable, `${def.name} should have workflowUsable: false`).toBe(false);
    }
  });
});
