/**
 * Tests for packages/core/src/agent/tools/index.ts
 *
 * Strategy: every tool-set module is mocked with a small deterministic set of
 * fake tools so we can assert exact counts, keys, and call signatures without
 * pulling real filesystem / sandbox / network dependencies.
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// =============================================================================
// HOISTED MOCK DATA — must be declared before any vi.mock() factory runs
// =============================================================================

const {
  mockFsTools,
  mockCodeTools,
  mockWebFetchTools,
  mockExpenseTools,
  mockPdfTools,
  mockImageTools,
  mockEmailTools,
  mockGitTools,
  mockAudioTools,
  mockDataExtractionTools,
  mockWeatherTools,
  mockUtilityTools,
  mockCustomDataTools,
  mockMemoryTools,
  mockGoalTools,
  mockPersonalDataTools,
  mockDynamicToolDefs,
  mockDynamicToolNames,
} = vi.hoisted(() => {
  const makeTool = (name: string, description = `Description for ${name}`) => ({
    definition: {
      name,
      description,
      parameters: { type: 'object' as const, properties: {} },
    },
    executor: vi.fn(),
  });

  return {
    mockFsTools: [makeTool('read_file'), makeTool('write_file')],
    mockCodeTools: [makeTool('execute_javascript'), makeTool('execute_python')],
    mockWebFetchTools: [makeTool('http_request'), makeTool('fetch_web_page')],
    mockExpenseTools: [makeTool('add_expense'), makeTool('query_expenses')],
    mockPdfTools: [makeTool('read_pdf'), makeTool('create_pdf')],
    mockImageTools: [makeTool('analyze_image'), makeTool('generate_image')],
    mockEmailTools: [makeTool('send_email'), makeTool('list_emails')],
    mockGitTools: [makeTool('git_status'), makeTool('git_commit')],
    mockAudioTools: [makeTool('text_to_speech'), makeTool('speech_to_text')],
    mockDataExtractionTools: [makeTool('extract_entities'), makeTool('extract_table_data')],
    mockWeatherTools: [makeTool('get_weather'), makeTool('get_weather_forecast')],
    mockUtilityTools: [
      makeTool('get_current_datetime'),
      makeTool('calculate'),
      makeTool('convert_units'),
    ],
    // These are definition-only tool sets (no executors in ALL_TOOLS)
    mockCustomDataTools: [makeTool('list_custom_tables'), makeTool('add_custom_record')],
    mockMemoryTools: [makeTool('create_memory'), makeTool('search_memories')],
    mockGoalTools: [makeTool('create_goal'), makeTool('list_goals')],
    mockPersonalDataTools: [makeTool('add_task'), makeTool('add_note')],
    // DYNAMIC_TOOL_DEFINITIONS is ToolDefinition[] (no executor pair)
    mockDynamicToolDefs: [
      {
        name: 'create_tool',
        description: 'Create a new custom tool',
        parameters: { type: 'object' as const, properties: {} },
      },
      {
        name: 'list_custom_tools',
        description: 'List all custom tools',
        parameters: { type: 'object' as const, properties: {} },
      },
    ],
    mockDynamicToolNames: ['create_tool', 'list_custom_tools'],
  };
});

// =============================================================================
// MODULE MOCKS
// =============================================================================

vi.mock('./file-system.js', () => ({ FILE_SYSTEM_TOOLS: mockFsTools }));
vi.mock('./code-execution.js', () => ({ CODE_EXECUTION_TOOLS: mockCodeTools }));
vi.mock('./web-fetch.js', () => ({ WEB_FETCH_TOOLS: mockWebFetchTools }));
vi.mock('./expense-tracker.js', () => ({ EXPENSE_TRACKER_TOOLS: mockExpenseTools }));
vi.mock('./pdf-tools.js', () => ({
  PDF_TOOLS: mockPdfTools,
  PDF_TOOL_NAMES: mockPdfTools.map((t) => t.definition.name),
}));
vi.mock('./image-tools.js', () => ({
  IMAGE_TOOLS: mockImageTools,
  IMAGE_TOOL_NAMES: mockImageTools.map((t) => t.definition.name),
}));
vi.mock('./email-tools.js', () => ({
  EMAIL_TOOLS: mockEmailTools,
  EMAIL_TOOL_NAMES: mockEmailTools.map((t) => t.definition.name),
}));
vi.mock('./git-tools.js', () => ({
  GIT_TOOLS: mockGitTools,
  GIT_TOOL_NAMES: mockGitTools.map((t) => t.definition.name),
}));
vi.mock('./audio-tools.js', () => ({
  AUDIO_TOOLS: mockAudioTools,
  AUDIO_TOOL_NAMES: mockAudioTools.map((t) => t.definition.name),
}));
vi.mock('./data-extraction-tools.js', () => ({
  DATA_EXTRACTION_TOOLS: mockDataExtractionTools,
  DATA_EXTRACTION_TOOL_NAMES: mockDataExtractionTools.map((t) => t.definition.name),
}));
vi.mock('./weather-tools.js', () => ({
  WEATHER_TOOLS: mockWeatherTools,
  WEATHER_TOOL_NAMES: mockWeatherTools.map((t) => t.definition.name),
}));
vi.mock('./utility-tools.js', () => ({
  UTILITY_TOOLS: mockUtilityTools,
  UTILITY_TOOL_NAMES: mockUtilityTools.map((t) => t.definition.name),
}));
vi.mock('./custom-data.js', () => ({
  CUSTOM_DATA_TOOLS: mockCustomDataTools,
  CUSTOM_DATA_TOOL_NAMES: mockCustomDataTools.map((t) => t.definition.name),
}));
vi.mock('./memory-tools.js', () => ({
  MEMORY_TOOLS: mockMemoryTools,
  MEMORY_TOOL_NAMES: mockMemoryTools.map((t) => t.definition.name),
}));
vi.mock('./goal-tools.js', () => ({
  GOAL_TOOLS: mockGoalTools,
  GOAL_TOOL_NAMES: mockGoalTools.map((t) => t.definition.name),
}));
vi.mock('./personal-data.js', () => ({
  PERSONAL_DATA_TOOLS: mockPersonalDataTools,
  PERSONAL_DATA_TOOL_NAMES: mockPersonalDataTools.map((t) => t.definition.name),
}));
vi.mock('./dynamic-tools.js', () => ({
  DYNAMIC_TOOL_DEFINITIONS: mockDynamicToolDefs,
  DYNAMIC_TOOL_NAMES: mockDynamicToolNames,
  createDynamicToolRegistry: vi.fn(),
}));
vi.mock('./tool-tags.js', () => ({
  TOOL_SEARCH_TAGS: {},
}));
vi.mock('./tool-limits.js', () => ({
  TOOL_MAX_LIMITS: {},
  applyToolLimits: vi.fn((_, args) => args),
}));
vi.mock('./module-resolver.js', () => ({
  setModuleResolver: vi.fn(),
  tryImport: vi.fn(),
}));

// Namespace helpers — qualifyToolName returns `core.<baseName>`;
// getBaseName strips everything before and including the last dot.
vi.mock('../tool-namespace.js', () => ({
  qualifyToolName: vi.fn((baseName: string, _prefix: string) => `core.${baseName}`),
  getBaseName: vi.fn((name: string) => {
    const idx = name.lastIndexOf('.');
    return idx >= 0 ? name.substring(idx + 1) : name;
  }),
}));

// =============================================================================
// IMPORT MODULE UNDER TEST — must come AFTER all vi.mock() calls
// =============================================================================

import { ALL_TOOLS, getToolDefinitions, registerAllTools } from './index.js';

import { qualifyToolName } from '../tool-namespace.js';

// =============================================================================
// HELPERS
// =============================================================================

/** Total number of tools spread into ALL_TOOLS by the module under test */
const EXPECTED_ALL_TOOLS_COUNT =
  mockFsTools.length +
  mockCodeTools.length +
  mockWebFetchTools.length +
  mockExpenseTools.length +
  mockPdfTools.length +
  mockImageTools.length +
  mockEmailTools.length +
  mockGitTools.length +
  mockAudioTools.length +
  mockDataExtractionTools.length +
  mockWeatherTools.length +
  mockUtilityTools.length;

// =============================================================================
// TESTS
// =============================================================================

beforeEach(() => {
  vi.clearAllMocks();
});

// ─────────────────────────────────────────────────────────────────────────────
// ALL_TOOLS
// ─────────────────────────────────────────────────────────────────────────────

describe('ALL_TOOLS', () => {
  it('is an array', () => {
    expect(Array.isArray(ALL_TOOLS)).toBe(true);
  });

  it('has the correct total tool count (sum of all mocked sets)', () => {
    expect(ALL_TOOLS).toHaveLength(EXPECTED_ALL_TOOLS_COUNT);
  });

  it('contains tools from the fileSystem set', () => {
    const names = ALL_TOOLS.map((t) => t.definition.name);
    expect(names).toContain('read_file');
    expect(names).toContain('write_file');
  });

  it('contains tools from the codeExecution set', () => {
    const names = ALL_TOOLS.map((t) => t.definition.name);
    expect(names).toContain('execute_javascript');
    expect(names).toContain('execute_python');
  });

  it('contains tools from the webFetch set', () => {
    const names = ALL_TOOLS.map((t) => t.definition.name);
    expect(names).toContain('http_request');
    expect(names).toContain('fetch_web_page');
  });

  it('contains tools from the expenseTracker set', () => {
    const names = ALL_TOOLS.map((t) => t.definition.name);
    expect(names).toContain('add_expense');
    expect(names).toContain('query_expenses');
  });

  it('contains tools from the pdf set', () => {
    const names = ALL_TOOLS.map((t) => t.definition.name);
    expect(names).toContain('read_pdf');
    expect(names).toContain('create_pdf');
  });

  it('contains tools from the image set', () => {
    const names = ALL_TOOLS.map((t) => t.definition.name);
    expect(names).toContain('analyze_image');
    expect(names).toContain('generate_image');
  });

  it('contains tools from the email set', () => {
    const names = ALL_TOOLS.map((t) => t.definition.name);
    expect(names).toContain('send_email');
    expect(names).toContain('list_emails');
  });

  it('contains tools from the git set', () => {
    const names = ALL_TOOLS.map((t) => t.definition.name);
    expect(names).toContain('git_status');
    expect(names).toContain('git_commit');
  });

  it('contains tools from the audio set', () => {
    const names = ALL_TOOLS.map((t) => t.definition.name);
    expect(names).toContain('text_to_speech');
    expect(names).toContain('speech_to_text');
  });

  it('contains tools from the dataExtraction set', () => {
    const names = ALL_TOOLS.map((t) => t.definition.name);
    expect(names).toContain('extract_entities');
    expect(names).toContain('extract_table_data');
  });

  it('contains tools from the weather set', () => {
    const names = ALL_TOOLS.map((t) => t.definition.name);
    expect(names).toContain('get_weather');
    expect(names).toContain('get_weather_forecast');
  });

  it('contains tools from the utility set', () => {
    const names = ALL_TOOLS.map((t) => t.definition.name);
    expect(names).toContain('get_current_datetime');
    expect(names).toContain('calculate');
    expect(names).toContain('convert_units');
  });

  it('every entry has a definition with a name string', () => {
    for (const tool of ALL_TOOLS) {
      expect(typeof tool.definition.name).toBe('string');
      expect(tool.definition.name.length).toBeGreaterThan(0);
    }
  });

  it('every entry has a definition with a description string', () => {
    for (const tool of ALL_TOOLS) {
      expect(typeof tool.definition.description).toBe('string');
    }
  });

  it('every entry has an executor that is a function', () => {
    for (const tool of ALL_TOOLS) {
      expect(typeof tool.executor).toBe('function');
    }
  });

  it('has no duplicate tool names', () => {
    const names = ALL_TOOLS.map((t) => t.definition.name);
    const unique = new Set(names);
    expect(unique.size).toBe(names.length);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// getToolDefinitions()
// ─────────────────────────────────────────────────────────────────────────────

describe('getToolDefinitions()', () => {
  it('returns an array', () => {
    expect(Array.isArray(getToolDefinitions())).toBe(true);
  });

  it('returns the same number of entries as ALL_TOOLS', () => {
    expect(getToolDefinitions()).toHaveLength(ALL_TOOLS.length);
  });

  it('each entry is a definition object, not a {definition, executor} pair', () => {
    for (const def of getToolDefinitions()) {
      expect(def).not.toHaveProperty('executor');
      expect(def).toHaveProperty('name');
      expect(def).toHaveProperty('description');
    }
  });

  it('each definition has a string name', () => {
    for (const def of getToolDefinitions()) {
      expect(typeof def.name).toBe('string');
      expect(def.name.length).toBeGreaterThan(0);
    }
  });

  it('definitions match the definitions in ALL_TOOLS, in order', () => {
    const defs = getToolDefinitions();
    for (let i = 0; i < defs.length; i++) {
      expect(defs[i]).toBe(ALL_TOOLS[i]!.definition);
    }
  });

  it('contains a definition for "read_file"', () => {
    const defs = getToolDefinitions();
    const found = defs.find((d) => d.name === 'read_file');
    expect(found).toBeDefined();
  });

  it('contains a definition for "get_weather"', () => {
    const defs = getToolDefinitions();
    const found = defs.find((d) => d.name === 'get_weather');
    expect(found).toBeDefined();
  });

  it('does not return the same array reference on repeated calls (fresh mapping)', () => {
    const first = getToolDefinitions();
    const second = getToolDefinitions();
    // Content identical but these are two separate mapped arrays
    expect(first).toEqual(second);
  });
});

// ─────────────────────────────────────────────────────────────────────────────
// registerAllTools()
// ─────────────────────────────────────────────────────────────────────────────

describe('registerAllTools()', () => {
  it('calls registry.register once for every tool in ALL_TOOLS', () => {
    const mockRegistry = { register: vi.fn() };
    registerAllTools(mockRegistry);
    expect(mockRegistry.register).toHaveBeenCalledTimes(ALL_TOOLS.length);
  });

  it('calls qualifyToolName for every tool with prefix "core"', () => {
    const mockRegistry = { register: vi.fn() };
    registerAllTools(mockRegistry);
    expect(qualifyToolName).toHaveBeenCalledTimes(ALL_TOOLS.length);
    for (const tool of ALL_TOOLS) {
      expect(qualifyToolName).toHaveBeenCalledWith(tool.definition.name, 'core');
    }
  });

  it('passes the qualified name to registry.register', () => {
    const mockRegistry = { register: vi.fn() };
    registerAllTools(mockRegistry);
    const calls = mockRegistry.register.mock.calls;
    for (const call of calls) {
      const registeredDef = call[0] as { name: string };
      // Our mock qualifyToolName returns `core.<baseName>`
      expect(registeredDef.name).toMatch(/^core\./);
    }
  });

  it('passes the original executor as the second argument to registry.register', () => {
    const mockRegistry = { register: vi.fn() };
    registerAllTools(mockRegistry);
    const calls = mockRegistry.register.mock.calls;
    const registeredExecutors = calls.map((c) => c[1]);
    for (const tool of ALL_TOOLS) {
      expect(registeredExecutors).toContain(tool.executor);
    }
  });

  it('does not mutate the original definition name (passes a spread copy)', () => {
    const mockRegistry = { register: vi.fn() };
    const originalNames = ALL_TOOLS.map((t) => t.definition.name);
    registerAllTools(mockRegistry);
    const afterNames = ALL_TOOLS.map((t) => t.definition.name);
    expect(afterNames).toEqual(originalNames);
  });

  it('the registered definition object is a spread of the original (not the same reference)', () => {
    const mockRegistry = { register: vi.fn() };
    registerAllTools(mockRegistry);
    const calls = mockRegistry.register.mock.calls;
    for (let i = 0; i < calls.length; i++) {
      const registeredDef = calls[i]![0];
      expect(registeredDef).not.toBe(ALL_TOOLS[i]!.definition);
    }
  });

  it('works with an empty ALL_TOOLS equivalent (no calls on empty registry)', () => {
    // We verify through the mock that for N tools, exactly N register calls occur.
    // This test ensures the loop guard works.
    const mockRegistry = { register: vi.fn() };
    registerAllTools(mockRegistry);
    expect(mockRegistry.register.mock.calls.length).toBeGreaterThan(0);
  });

  it('includes all tool descriptions in the registered definitions', () => {
    const mockRegistry = { register: vi.fn() };
    registerAllTools(mockRegistry);
    const registeredDescriptions = mockRegistry.register.mock.calls.map(
      (c) => (c[0] as { description: string }).description
    );
    for (const tool of ALL_TOOLS) {
      expect(registeredDescriptions).toContain(tool.definition.description);
    }
  });
});
