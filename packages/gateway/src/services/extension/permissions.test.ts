/**
 * Extension Permission Checker Tests
 */

import { describe, it, expect, vi, beforeEach } from 'vitest';

// ---------------------------------------------------------------------------
// Mock logger
// ---------------------------------------------------------------------------

const { mockWarn } = vi.hoisted(() => ({ mockWarn: vi.fn() }));

vi.mock('../log.js', () => ({
  getLog: vi.fn(() => ({ warn: mockWarn, info: vi.fn(), error: vi.fn(), debug: vi.fn() })),
}));

import { ToolRegistry, isCallToolHardBlocked, registerAllTools } from '@ownpilot/core/tools';
import { registerGatewayTools } from '../../tools/registry/core-registration.js';
import type { SkillPermission } from './types.js';
import {
  FREE_TOOLS,
  PERMISSION_TOOLS,
  getRequiredPermission,
  checkPermission,
  getPermissionDescription,
  getPermissionSensitivity,
  getAllPermissions,
  logPermissionDenied,
} from './permissions.js';

beforeEach(() => {
  vi.clearAllMocks();
});

describe('the lists of tools', () => {
  const registry = new ToolRegistry();
  registerAllTools(registry);
  registerGatewayTools(registry, 'default');
  const tools = new Set(
    registry.getAllTools().map((t) => t.definition.name.replace(/^core\./, ''))
  );

  it('name only tools that exist, and none that is blocked anyway', () => {
    const listed = [...Object.values(PERMISSION_TOOLS).flat(), ...FREE_TOOLS];
    expect(listed.filter((name) => !tools.has(name))).toEqual([]);
    expect(listed.filter((name) => isCallToolHardBlocked(name))).toEqual([]);
    expect(new Set(listed).size).toBe(listed.length);
  });

  it('leave every other tool closed, whatever is granted', () => {
    const listed = new Set([...Object.values(PERMISSION_TOOLS).flat(), ...FREE_TOOLS]);
    const others = [...tools].filter((name) => !listed.has(name));
    expect(others).toEqual(
      expect.arrayContaining(['config_set_entry', 'run_cli_tool', 'start_claw', 'read_file'])
    );
    expect(others.filter((name) => checkPermission(name, getAllPermissions()))).toEqual([]);
  });

  it('are closed without the permission, and open with it', () => {
    for (const [permission, names] of Object.entries(PERMISSION_TOOLS)) {
      const rest = getAllPermissions().filter((p) => p !== permission);
      for (const name of names) {
        expect(checkPermission(name, rest), name).toBe(false);
        expect(checkPermission(name, undefined), name).toBe(false);
        expect(checkPermission(`core.${name}`, [permission as SkillPermission]), name).toBe(true);
      }
    }
    expect(checkPermission('date_diff', undefined)).toBe(true);
  });
});

describe('checkPermission', () => {
  it('does not take the tool of a plugin or another extension for one of OwnPilot', () => {
    expect(checkPermission('custom.add_task', ['tasks'])).toBe(false);
    expect(checkPermission('ext.other.date_diff', ['tasks'])).toBe(false);
    const args = { path: 'https://example.com/a.pdf' };
    expect(checkPermission('custom.read_pdf', ['network'], args)).toBe(false);
  });

  it('asks for network when a tool gets a web address', () => {
    const args = { path: 'https://example.com/a.pdf' };
    expect(getRequiredPermission('read_pdf', args)).toBe('network');
    expect(checkPermission('read_pdf', ['tasks'], args)).toBe(false);
    expect(checkPermission('read_pdf', ['network'], args)).toBe(true);
    expect(checkPermission('read_pdf', ['network'], { path: 'a.pdf' })).toBe(false);
  });

  it.each(['create_trigger', 'cron_from_natural_language'])('judges what %s runs later', (name) => {
    const may = (action_type: string, action_payload: unknown) =>
      checkPermission(name, ['triggers', 'tasks'], { action_type, action_payload });
    expect(may('notification', { message: 'Hi' })).toBe(true);
    expect(may('chat', { prompt: 'Hi' })).toBe(false);
    expect(may('run_heartbeat', {})).toBe(false);
    expect(may('tool', { tool: 'add_task' })).toBe(true);
    expect(may('tool', '{"tool":"add_task"}')).toBe(true);
    expect(may('tool', { tool: 'add_note' })).toBe(false);
    expect(may('tool', { tool: 'execute_shell' })).toBe(false);
    expect(may('tool', {})).toBe(false);
    expect(may('workflow', { workflowId: 'w' })).toBe(false);
  });
});

// ============================================================================
// getPermissionDescription
// ============================================================================

describe('getPermissionDescription', () => {
  it('returns description for memories', () => {
    expect(getPermissionDescription('memories')).toBe('Access and modify AI memories');
  });

  it('returns description for goals', () => {
    expect(getPermissionDescription('goals')).toBe('Create and manage goals');
  });

  it('returns description for tasks', () => {
    expect(getPermissionDescription('tasks')).toBe('Create and manage tasks');
  });

  it('returns description for contacts', () => {
    expect(getPermissionDescription('contacts')).toBe('Access and modify contacts');
  });

  it('returns description for calendar', () => {
    expect(getPermissionDescription('calendar')).toBe('Access and modify calendar events');
  });

  it('returns description for notes', () => {
    expect(getPermissionDescription('notes')).toBe('Create and manage notes');
  });

  it('returns description for custom-data', () => {
    expect(getPermissionDescription('custom-data')).toBe('Create and manage custom data tables');
  });

  it('returns description for triggers', () => {
    expect(getPermissionDescription('triggers')).toBe('Create and manage automation triggers');
  });

  it('returns description for network', () => {
    expect(getPermissionDescription('network')).toBe('Make HTTP requests to external services');
  });

  it('returns description for browser', () => {
    expect(getPermissionDescription('browser')).toBe('Control headless browser for web automation');
  });

  it('returns description for config', () => {
    expect(getPermissionDescription('config')).toBe('Access configuration settings');
  });

  it('returns description for expenses', () => {
    expect(getPermissionDescription('expenses')).toBe('Create and manage expense records');
  });

  it('returns description for bookmarks', () => {
    expect(getPermissionDescription('bookmarks')).toBe('Create and manage bookmarks');
  });
});

// ============================================================================
// getPermissionSensitivity
// ============================================================================

describe('getPermissionSensitivity', () => {
  it('returns high for network', () => {
    expect(getPermissionSensitivity('network')).toBe('high');
  });

  it('returns high for browser', () => {
    expect(getPermissionSensitivity('browser')).toBe('high');
  });

  it('returns high for config', () => {
    expect(getPermissionSensitivity('config')).toBe('high');
  });

  it('returns medium for contacts', () => {
    expect(getPermissionSensitivity('contacts')).toBe('medium');
  });

  it('returns medium for calendar', () => {
    expect(getPermissionSensitivity('calendar')).toBe('medium');
  });

  it('returns medium for expenses', () => {
    expect(getPermissionSensitivity('expenses')).toBe('medium');
  });

  it('returns medium for custom-data', () => {
    expect(getPermissionSensitivity('custom-data')).toBe('medium');
  });

  it('returns medium for triggers', () => {
    expect(getPermissionSensitivity('triggers')).toBe('medium');
  });

  it('returns low for memories', () => {
    expect(getPermissionSensitivity('memories')).toBe('low');
  });

  it('returns low for goals', () => {
    expect(getPermissionSensitivity('goals')).toBe('low');
  });

  it('returns low for tasks', () => {
    expect(getPermissionSensitivity('tasks')).toBe('low');
  });

  it('returns low for notes', () => {
    expect(getPermissionSensitivity('notes')).toBe('low');
  });

  it('returns low for bookmarks', () => {
    expect(getPermissionSensitivity('bookmarks')).toBe('low');
  });
});

// ============================================================================
// getAllPermissions
// ============================================================================

describe('getAllPermissions', () => {
  it('returns an array of all permissions', () => {
    const perms = getAllPermissions();
    expect(Array.isArray(perms)).toBe(true);
    expect(perms.length).toBe(14);
  });

  it('includes all expected permission categories', () => {
    const perms = getAllPermissions();
    const expected = [
      'memories',
      'goals',
      'tasks',
      'contacts',
      'calendar',
      'notes',
      'custom-data',
      'triggers',
      'network',
      'browser',
      'config',
      'expenses',
      'bookmarks',
      'habits',
    ];
    for (const perm of expected) {
      expect(perms).toContain(perm);
    }
  });
});

// ============================================================================
// logPermissionDenied
// ============================================================================

describe('logPermissionDenied', () => {
  it('calls log.warn with extension id, tool name, and permission', () => {
    logPermissionDenied('ext-123', 'create_task', 'tasks');
    expect(mockWarn).toHaveBeenCalledOnce();
    const msg = mockWarn.mock.calls[0]![0] as string;
    expect(msg).toContain('ext-123');
    expect(msg).toContain('create_task');
    expect(msg).toContain('tasks');
  });

  it('mentions "Permission denied" in warning', () => {
    logPermissionDenied('ext-456', 'http_request', 'network');
    const msg = mockWarn.mock.calls[0]![0] as string;
    expect(msg).toContain('Permission denied');
  });

  it('can be called for any valid permission', () => {
    expect(() => {
      logPermissionDenied('ext-789', 'browse_web', 'browser');
    }).not.toThrow();
  });
});
