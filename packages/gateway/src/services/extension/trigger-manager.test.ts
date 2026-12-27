import { describe, it, expect, vi, beforeEach } from 'vitest';

// ── Mocks ──

const mockTriggerService = {
  listTriggers: vi.fn(async () => []),
  createTrigger: vi.fn(async () => ({ id: 'trig-1' })),
  deleteTrigger: vi.fn(async () => true),
  updateTrigger: vi.fn(async () => null),
};

vi.mock('@ownpilot/core/services', async (importOriginal) => ({
  ...(await importOriginal()),
  getServiceRegistry: vi.fn(() => ({
    get: vi.fn(() => mockTriggerService),
  })),
  getTriggerService: vi.fn(() => mockTriggerService),
  Services: { Trigger: 'trigger' },
}));

vi.mock('../../db/repositories/extensions.js', () => ({
  extensionsRepo: {
    getAll: vi.fn(() => [{ id: 'ext-1' }, { id: 'ext-2' }]),
    getEnabled: vi.fn(() => []),
    updatePermissions: vi.fn(),
    getById: vi.fn(() => ({ grantedPermissions: ['tasks'] })),
  },
}));

vi.mock('../log.js', () => ({
  getLog: () => ({ info: vi.fn(), warn: vi.fn(), debug: vi.fn(), error: vi.fn() }),
}));

const {
  activateExtensionTriggers,
  deactivateExtensionTriggers,
  cleanupOrphanTriggers,
  activateMissingTriggers,
  setExtensionPermissions,
} = await import('./trigger-manager.js');
const { getTriggerService } = await import('@ownpilot/core/services');
const { extensionsRepo } = await import('../../db/repositories/extensions.js');

// ── Tests ──

beforeEach(() => {
  vi.clearAllMocks();
});

it('switches off only what ran because of a permission that is gone, and nothing on', async () => {
  const tool = (name: string, tool: string) => ({
    name,
    action: { type: 'tool', payload: { tool } },
  });
  const triggers = [
    tool('Task', 'add_task'),
    tool('Note', 'add_note'),
    { name: 'Chat', action: { type: 'chat', payload: {} } },
  ];
  const manifest = { id: 'ext-1', triggers };
  const record = { userId: 'user-1', manifest, grantedPermissions: ['tasks'] };
  vi.mocked(extensionsRepo.getById).mockReturnValue(record as never);
  mockTriggerService.listTriggers.mockResolvedValue(
    triggers.map(({ name }) => ({ id: name, name: `[Ext:ext-1] ${name}`, enabled: true })) as never
  );

  await setExtensionPermissions('ext-1', ['tasks', 'notes']);
  expect(mockTriggerService.updateTrigger).not.toHaveBeenCalled();
  expect(extensionsRepo.updatePermissions).toHaveBeenCalledWith('ext-1', ['tasks', 'notes']);

  mockTriggerService.updateTrigger.mockRejectedValueOnce(new Error('database'));
  await expect(setExtensionPermissions('ext-1', [])).rejects.toThrow('database');
  expect(extensionsRepo.updatePermissions).toHaveBeenCalledOnce();

  mockTriggerService.updateTrigger.mockClear();
  await setExtensionPermissions('ext-1', []);
  expect(mockTriggerService.updateTrigger.mock.calls).toEqual([
    ['user-1', 'Task', { enabled: false }],
  ]);
  expect(extensionsRepo.updatePermissions).toHaveBeenLastCalledWith('ext-1', []);
  expect(mockTriggerService.createTrigger).not.toHaveBeenCalled();
});

describe('activateExtensionTriggers', () => {
  it('does nothing when manifest has no triggers', async () => {
    await activateExtensionTriggers({ id: 'ext-1', name: 'Test', triggers: [] } as never, 'user-1');
    expect(mockTriggerService.createTrigger).not.toHaveBeenCalled();
  });

  it('does nothing when triggers is undefined', async () => {
    await activateExtensionTriggers({ id: 'ext-1', name: 'Test' } as never, 'user-1');
    expect(mockTriggerService.createTrigger).not.toHaveBeenCalled();
  });

  it('removes the previous version triggers when the new manifest declares none', async () => {
    mockTriggerService.listTriggers.mockResolvedValue([
      { id: 'old-1', name: '[Ext:ext-1] Old trigger' },
      { id: 'sib', name: '[Ext:ext-10] Sibling' },
    ]);

    await activateExtensionTriggers({ id: 'ext-1', name: 'Test' } as never, 'user-1');

    expect(mockTriggerService.deleteTrigger).toHaveBeenCalledTimes(1);
    expect(mockTriggerService.deleteTrigger).toHaveBeenCalledWith('user-1', 'old-1');
    expect(mockTriggerService.createTrigger).not.toHaveBeenCalled();
  });

  it('removes existing triggers with same prefix before creating', async () => {
    mockTriggerService.listTriggers.mockResolvedValue([
      { id: 'old-1', name: '[Ext:ext-1] Old trigger' },
      { id: 'other', name: 'Unrelated trigger' },
    ]);

    await activateExtensionTriggers(
      {
        id: 'ext-1',
        name: 'Test',
        triggers: [
          { name: 'New', type: 'cron', config: {}, action: { type: 'notification', payload: {} } },
        ],
      } as never,
      'user-1'
    );

    expect(mockTriggerService.deleteTrigger).toHaveBeenCalledWith('user-1', 'old-1');
    expect(mockTriggerService.deleteTrigger).not.toHaveBeenCalledWith('user-1', 'other');
  });

  it.each([
    [{ type: 'notification', payload: { message: 'm' } }, true],
    [{ type: 'tool', payload: { tool: 'add_task' } }, true],
    [{ type: 'tool', payload: { tool: 'add_note' } }, false],
    [{ type: 'chat', payload: { prompt: 'p' } }, false],
    [{ type: 'workflow', payload: { workflowId: 'w' } }, false],
    [{ type: 'notification', payload: {}, preRun: { tool: 'x' } }, false],
  ])('%j is switched on: %s', async (action, enabled) => {
    const triggers = [{ name: 'T', type: 'schedule', config: {}, action }];
    await activateExtensionTriggers({ id: 'ext-1', name: 'Test', triggers } as never, 'user-1');
    expect(mockTriggerService.createTrigger).toHaveBeenCalledWith(
      'user-1',
      expect.objectContaining({ enabled })
    );
  });

  it('creates triggers with prefixed name', async () => {
    await activateExtensionTriggers(
      {
        id: 'ext-1',
        name: 'My Extension',
        triggers: [
          {
            name: 'Daily Check',
            type: 'cron',
            config: { cron: '0 9 * * *' },
            action: { type: 'notification', payload: {} },
            description: 'Runs daily',
          },
        ],
      } as never,
      'user-1'
    );

    expect(mockTriggerService.createTrigger).toHaveBeenCalledWith('user-1', {
      name: '[Ext:ext-1] Daily Check',
      description: 'Runs daily',
      type: 'cron',
      config: { cron: '0 9 * * *' },
      action: { type: 'notification', payload: {} },
      enabled: true,
    });
  });

  it('continues creating remaining triggers on failure', async () => {
    mockTriggerService.createTrigger
      .mockRejectedValueOnce(new Error('fail'))
      .mockResolvedValueOnce({ id: 'trig-2' });

    await activateExtensionTriggers(
      {
        id: 'ext-1',
        name: 'Test',
        triggers: [
          { name: 'A', type: 'cron', config: {}, action: { type: 'notification', payload: {} } },
          { name: 'B', type: 'cron', config: {}, action: { type: 'notification', payload: {} } },
        ],
      } as never,
      'user-1'
    );

    expect(mockTriggerService.createTrigger).toHaveBeenCalledTimes(2);
  });
});

describe('deactivateExtensionTriggers', () => {
  it('deletes triggers matching extension prefix', async () => {
    mockTriggerService.listTriggers.mockResolvedValue([
      { id: 't1', name: '[Ext:ext-1] Trigger A' },
      { id: 't2', name: '[Ext:ext-1] Trigger B' },
      { id: 't3', name: '[Ext:ext-2] Other' },
    ]);

    await deactivateExtensionTriggers('ext-1', 'user-1');

    expect(mockTriggerService.deleteTrigger).toHaveBeenCalledTimes(2);
    expect(mockTriggerService.deleteTrigger).toHaveBeenCalledWith('user-1', 't1');
    expect(mockTriggerService.deleteTrigger).toHaveBeenCalledWith('user-1', 't2');
  });

  it('handles errors gracefully', async () => {
    mockTriggerService.listTriggers.mockRejectedValue(new Error('fail'));
    await expect(deactivateExtensionTriggers('ext-1', 'user-1')).resolves.toBeUndefined();
  });
});

describe('cleanupOrphanTriggers', () => {
  it('removes triggers for extensions not in DB', async () => {
    // extensionsRepo.getAll returns ext-1 and ext-2
    mockTriggerService.listTriggers.mockResolvedValue([
      { id: 't1', name: '[Ext:ext-1] Valid' },
      { id: 't2', name: '[Ext:deleted-ext] Orphan' },
      { id: 't3', name: 'Regular trigger' },
    ]);

    const cleaned = await cleanupOrphanTriggers('user-1');

    expect(cleaned).toBe(1);
    expect(mockTriggerService.deleteTrigger).toHaveBeenCalledWith('user-1', 't2');
    expect(mockTriggerService.deleteTrigger).toHaveBeenCalledTimes(1);
  });

  it('returns 0 when no orphans', async () => {
    mockTriggerService.listTriggers.mockResolvedValue([{ id: 't1', name: '[Ext:ext-1] Valid' }]);

    const cleaned = await cleanupOrphanTriggers('user-1');
    expect(cleaned).toBe(0);
  });

  it('handles errors gracefully', async () => {
    mockTriggerService.listTriggers.mockRejectedValue(new Error('DB error'));
    const cleaned = await cleanupOrphanTriggers();
    expect(cleaned).toBe(0);
  });
});

describe('activateMissingTriggers', () => {
  const trig = { name: 'daily', type: 'schedule', config: {}, action: { type: 'chat' } };

  it('activates only enabled extensions that declare triggers and have none yet', async () => {
    // Regression: the boot scan installs extensions before the trigger service
    // exists, so their triggers were never created. Existing triggers must be
    // left alone (no delete/recreate) so user toggles and history survive.
    vi.mocked(extensionsRepo.getEnabled).mockReturnValue([
      { id: 'boot-ext', manifest: { id: 'boot-ext', name: 'Boot', triggers: [trig] } },
      { id: 'has-trig', manifest: { id: 'has-trig', name: 'Has', triggers: [trig] } },
      { id: 'no-trig', manifest: { id: 'no-trig', name: 'None' } },
    ] as never);
    mockTriggerService.listTriggers.mockResolvedValue([
      { id: 't1', name: '[Ext:has-trig] daily' },
    ] as never);

    expect(await activateMissingTriggers('default')).toBe(1);

    expect(mockTriggerService.createTrigger).toHaveBeenCalledTimes(1);
    expect(mockTriggerService.createTrigger).toHaveBeenCalledWith(
      'default',
      expect.objectContaining({ name: '[Ext:boot-ext] daily' })
    );
    expect(mockTriggerService.deleteTrigger).not.toHaveBeenCalled();
  });

  it('returns 0 without touching anything when the trigger service is unavailable', async () => {
    vi.mocked(getTriggerService).mockImplementationOnce(() => {
      throw new Error('not initialized');
    });
    expect(await activateMissingTriggers('default')).toBe(0);
    expect(mockTriggerService.listTriggers).not.toHaveBeenCalled();
  });
});
