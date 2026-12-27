import { describe, it, expect } from 'vitest';
import { TOOL_GROUPS, DEFAULT_ENABLED_GROUPS, getGroupsForTool } from './tool-config.js';
import {
  CUSTOM_DATA_TOOLS,
  GOAL_TOOLS,
  MEMORY_TOOLS,
  PERSONAL_DATA_TOOLS,
  ToolRegistry,
  registerAllTools,
  registerCoreTools,
} from './tools/index.js';

// ===========================================================================
// TOOL_GROUPS constant
// ===========================================================================

describe('TOOL_GROUPS', () => {
  const groupIds = Object.keys(TOOL_GROUPS);

  it('contains always-on groups', () => {
    for (const id of [
      'core',
      'filesystem',
      'personalData',
      'customData',
      'memory',
      'goals',
      'utilities',
      'customTools',
    ]) {
      expect(TOOL_GROUPS[id]).toBeDefined();
    }
  });

  it('contains toggleable groups', () => {
    for (const id of [
      'codeExecution',
      'webFetch',
      'media',
      'communication',
      'devTools',
      'finance',
    ]) {
      expect(TOOL_GROUPS[id]).toBeDefined();
    }
  });

  it('has every tool of core, or a disabled group would leave tools open', () => {
    const registry = new ToolRegistry();
    registerAllTools(registry);
    registerCoreTools(registry);
    const tools = [
      ...registry.getDefinitions(),
      ...CUSTOM_DATA_TOOLS,
      ...GOAL_TOOLS,
      ...MEMORY_TOOLS,
      ...PERSONAL_DATA_TOOLS,
    ].map((tool) => tool.name);

    expect(tools.length).toBeGreaterThan(150);
    expect(tools.filter((name) => getGroupsForTool(name).length === 0)).toEqual([]);
  });

  it('has nothing that reaches the web in a group that is always on', () => {
    for (const name of ['download_file', 'fetch_web_page', 'search_web', 'http_request']) {
      expect(getGroupsForTool(name).some((group) => group.alwaysOn)).toBe(false);
    }
  });

  it('has exactly 15 groups', () => {
    expect(groupIds.length).toBe(15);
  });

  it('always-on groups have alwaysOn flag', () => {
    for (const id of ['core', 'filesystem', 'personalData', 'memory']) {
      expect(TOOL_GROUPS[id].alwaysOn).toBe(true);
    }
  });

  it('toggleable groups do not have alwaysOn flag', () => {
    for (const id of [
      'codeExecution',
      'webFetch',
      'media',
      'communication',
      'devTools',
      'finance',
    ]) {
      expect(TOOL_GROUPS[id].alwaysOn).toBeFalsy();
    }
  });

  describe('group structure', () => {
    it.each(groupIds)('group "%s" has all required fields', (groupId) => {
      const group = TOOL_GROUPS[groupId];
      expect(typeof group.id).toBe('string');
      expect(group.id.length).toBeGreaterThan(0);
      expect(typeof group.name).toBe('string');
      expect(group.name.length).toBeGreaterThan(0);
      expect(typeof group.description).toBe('string');
      expect(group.description.length).toBeGreaterThan(0);
      expect(typeof group.defaultEnabled).toBe('boolean');
      expect(Array.isArray(group.tools)).toBe(true);
    });

    it.each(groupIds)('group "%s" has a non-empty tools array', (groupId) => {
      expect(TOOL_GROUPS[groupId].tools.length).toBeGreaterThan(0);
    });

    it.each(groupIds)('group "%s" id matches its key', (groupId) => {
      expect(TOOL_GROUPS[groupId].id).toBe(groupId);
    });
  });

  describe('no duplicate tool names', () => {
    it('has no duplicate tool names, except web search inside webFetch', () => {
      const seen = new Set<string>();
      const duplicates: string[] = [];

      for (const group of Object.values(TOOL_GROUPS)) {
        for (const tool of group.tools) {
          if (seen.has(tool)) {
            duplicates.push(tool);
          }
          seen.add(tool);
        }
      }

      expect(duplicates.sort()).toEqual([...TOOL_GROUPS.webSearch!.tools].sort());
    });
  });

  describe('personalData group merges old groups', () => {
    it('contains task tools', () => {
      const tools = TOOL_GROUPS.personalData.tools;
      expect(tools).toContain('add_task');
      expect(tools).toContain('list_tasks');
      expect(tools).toContain('complete_task');
    });

    it('contains note tools', () => {
      const tools = TOOL_GROUPS.personalData.tools;
      expect(tools).toContain('add_note');
      expect(tools).toContain('list_notes');
    });

    it('contains bookmark tools', () => {
      const tools = TOOL_GROUPS.personalData.tools;
      expect(tools).toContain('add_bookmark');
      expect(tools).toContain('list_bookmarks');
    });

    it('contains calendar tools', () => {
      const tools = TOOL_GROUPS.personalData.tools;
      expect(tools).toContain('add_calendar_event');
      expect(tools).toContain('list_calendar_events');
    });

    it('contains contact tools', () => {
      const tools = TOOL_GROUPS.personalData.tools;
      expect(tools).toContain('add_contact');
      expect(tools).toContain('list_contacts');
    });
  });

  describe('media group merges image+audio+pdf', () => {
    it('contains image tools', () => {
      const tools = TOOL_GROUPS.media.tools;
      expect(tools).toContain('analyze_image');
      expect(tools).toContain('generate_image');
      expect(tools).toContain('resize_image');
    });

    it('contains audio tools', () => {
      const tools = TOOL_GROUPS.media.tools;
      expect(tools).toContain('text_to_speech');
      expect(tools).toContain('speech_to_text');
    });

    it('contains pdf tools', () => {
      const tools = TOOL_GROUPS.media.tools;
      expect(tools).toContain('read_pdf');
      expect(tools).toContain('create_pdf');
    });
  });

  describe('communication group merges email+weather', () => {
    it('contains email tools', () => {
      const tools = TOOL_GROUPS.communication.tools;
      expect(tools).toContain('send_email');
      expect(tools).toContain('list_emails');
    });

    it('contains weather tools', () => {
      const tools = TOOL_GROUPS.communication.tools;
      expect(tools).toContain('get_weather');
      expect(tools).toContain('get_weather_forecast');
    });
  });

  describe('utilities group merges utility sub-groups', () => {
    const tools = TOOL_GROUPS.utilities.tools;

    it('contains date/time tools', () => {
      expect(tools).toContain('date_diff');
      expect(tools).toContain('date_add');
    });

    it('contains text processing tools', () => {
      expect(tools).toContain('format_json');
      expect(tools).toContain('count_text');
      expect(tools).toContain('transform_text');
      expect(tools).toContain('run_regex');
    });

    it('contains conversion tools', () => {
      expect(tools).toContain('convert_units');
      expect(tools).toContain('encode_decode');
      expect(tools).toContain('hash_text');
    });

    it('contains data extraction tools', () => {
      expect(tools).toContain('extract_entities');
      expect(tools).toContain('extract_table_data');
    });
  });
});

// ===========================================================================
// DEFAULT_ENABLED_GROUPS
// ===========================================================================

describe('DEFAULT_ENABLED_GROUPS', () => {
  it('is a non-empty array', () => {
    expect(DEFAULT_ENABLED_GROUPS.length).toBeGreaterThan(0);
  });

  it('contains always-on groups', () => {
    expect(DEFAULT_ENABLED_GROUPS).toContain('core');
    expect(DEFAULT_ENABLED_GROUPS).toContain('filesystem');
    expect(DEFAULT_ENABLED_GROUPS).toContain('personalData');
    expect(DEFAULT_ENABLED_GROUPS).toContain('customData');
    expect(DEFAULT_ENABLED_GROUPS).toContain('memory');
    expect(DEFAULT_ENABLED_GROUPS).toContain('goals');
    expect(DEFAULT_ENABLED_GROUPS).toContain('utilities');
    expect(DEFAULT_ENABLED_GROUPS).toContain('customTools');
    expect(DEFAULT_ENABLED_GROUPS).toContain('webSearch');
  });

  it('does not contain disabled-by-default groups', () => {
    expect(DEFAULT_ENABLED_GROUPS).not.toContain('codeExecution');
    expect(DEFAULT_ENABLED_GROUPS).not.toContain('webFetch');
    expect(DEFAULT_ENABLED_GROUPS).not.toContain('media');
    expect(DEFAULT_ENABLED_GROUPS).not.toContain('communication');
    expect(DEFAULT_ENABLED_GROUPS).not.toContain('devTools');
    expect(DEFAULT_ENABLED_GROUPS).not.toContain('finance');
  });

  it('only contains valid group ids', () => {
    for (const id of DEFAULT_ENABLED_GROUPS) {
      expect(TOOL_GROUPS[id]).toBeDefined();
    }
  });
});

// ===========================================================================
// getGroupsForTool
// ===========================================================================

describe('getGroupsForTool', () => {
  it('finds the correct group for a core tool', () => {
    const [group] = getGroupsForTool('get_current_time');
    expect(group).toBeDefined();
    expect(group?.id).toBe('core');
  });

  it('finds the correct group for a filesystem tool', () => {
    const [group] = getGroupsForTool('read_file');
    expect(group).toBeDefined();
    expect(group?.id).toBe('filesystem');
  });

  it('finds the correct group for a task tool (personalData)', () => {
    const [group] = getGroupsForTool('add_task');
    expect(group).toBeDefined();
    expect(group?.id).toBe('personalData');
  });

  it('finds the correct group for a note tool (personalData)', () => {
    const [group] = getGroupsForTool('add_note');
    expect(group).toBeDefined();
    expect(group?.id).toBe('personalData');
  });

  it('finds the correct group for a memory tool', () => {
    const [group] = getGroupsForTool('create_memory');
    expect(group).toBeDefined();
    expect(group?.id).toBe('memory');
  });

  it('finds the correct group for a goal tool', () => {
    const [group] = getGroupsForTool('create_goal');
    expect(group).toBeDefined();
    expect(group?.id).toBe('goals');
  });

  it('finds the correct group for code execution tool', () => {
    const [group] = getGroupsForTool('execute_javascript');
    expect(group).toBeDefined();
    expect(group?.id).toBe('codeExecution');
  });

  it('finds the correct group for an email tool (communication)', () => {
    const [group] = getGroupsForTool('send_email');
    expect(group).toBeDefined();
    expect(group?.id).toBe('communication');
  });

  it('finds the correct group for a weather tool (communication)', () => {
    const [group] = getGroupsForTool('get_weather');
    expect(group).toBeDefined();
    expect(group?.id).toBe('communication');
  });

  it('finds the correct group for a git tool (devTools)', () => {
    const [group] = getGroupsForTool('git_commit');
    expect(group).toBeDefined();
    expect(group?.id).toBe('devTools');
  });

  it('finds the correct group for a custom tools tool', () => {
    const [group] = getGroupsForTool('create_tool');
    expect(group).toBeDefined();
    expect(group?.id).toBe('customTools');
  });

  it('finds the correct group for an image tool (media)', () => {
    const [group] = getGroupsForTool('analyze_image');
    expect(group).toBeDefined();
    expect(group?.id).toBe('media');
  });

  it('finds the correct group for an expense tool (finance)', () => {
    const [group] = getGroupsForTool('add_expense');
    expect(group).toBeDefined();
    expect(group?.id).toBe('finance');
  });

  it('finds the correct group for a utility tool', () => {
    const [group] = getGroupsForTool('format_json');
    expect(group).toBeDefined();
    expect(group?.id).toBe('utilities');
  });

  it('returns undefined for an unknown tool', () => {
    const [group] = getGroupsForTool('nonexistent_tool_xyz');
    expect(group).toBeUndefined();
  });

  it('returns undefined for an empty string', () => {
    const [group] = getGroupsForTool('');
    expect(group).toBeUndefined();
  });

  it('resolves namespaced tool names via base name', () => {
    const [group] = getGroupsForTool('core.get_current_time');
    expect(group).toBeDefined();
    expect(group?.id).toBe('core');
  });
});
