import { beforeEach, describe, expect, it, vi } from 'vitest';

const h = vi.hoisted(() => ({
  capture: {} as Record<string, unknown>,
  task: vi.fn(async () => ({ id: 'task-1' })),
  note: vi.fn(async () => ({ id: 'note-1' })),
  bookmark: vi.fn(async () => ({ id: 'bookmark-1' })),
  broadcast: vi.fn(),
}));

vi.mock('../db/repositories/captures.js', () => ({
  CapturesRepository: vi.fn(function () {
    return {
      // What the real one does, without the database
      process: async (id: string, as: string, make: (c: unknown) => Promise<string>) => {
        if (id !== 'cap_1') return null;
        if (h.capture.processed) return h.capture;
        const itemId = await make(h.capture);
        return { ...h.capture, processed: true, processedAsType: as, processedAsId: itemId };
      },
      getInbox: async () => [h.capture],
      getInboxCount: async () => 1,
    };
  }),
}));
vi.mock('../db/repositories/tasks.js', () => ({
  TasksRepository: vi.fn(function () {
    return { create: h.task };
  }),
}));
vi.mock('../db/repositories/notes.js', () => ({
  NotesRepository: vi.fn(function () {
    return { create: h.note };
  }),
}));
vi.mock('../db/repositories/bookmarks.js', () => ({
  BookmarksRepository: vi.fn(function () {
    return { create: h.bookmark };
  }),
}));
vi.mock('../ws/server.js', () => ({ wsGateway: { broadcast: h.broadcast } }));

const { processCapture } = await import('./captures.js');
const { executeCaptureTool } = await import('../tools/capture-tools.js');

beforeEach(() => {
  vi.clearAllMocks();
  h.capture = { id: 'cap_1', content: 'Buy milk', type: 'todo', tags: ['home'], processed: false };
});

describe('processCapture', () => {
  it('makes a task and tells both lists about it', async () => {
    const result = await processCapture('default', 'cap_1', 'task');
    expect(h.task).toHaveBeenCalledWith({
      title: 'Buy milk',
      description: undefined,
      tags: ['home'],
    });
    expect(result).toMatchObject({ processedAsType: 'task', processedAsId: 'task-1' });
    expect(h.broadcast.mock.calls).toEqual([
      ['data:changed', { entity: 'capture', action: 'updated', id: 'cap_1' }],
      ['data:changed', { entity: 'task', action: 'created', id: 'task-1' }],
    ]);
  });

  it('takes the first line as the title and keeps the whole text', async () => {
    const content = `Plan the trip\nbook a hotel`;
    h.capture.content = content;
    await processCapture('default', 'cap_1', 'task');
    expect(h.task).toHaveBeenCalledWith(
      expect.objectContaining({ title: 'Plan the trip', description: content })
    );
  });

  it('cuts a long title at a word', async () => {
    h.capture.content = 'word '.repeat(60).trim();
    await processCapture('default', 'cap_1', 'note');
    const { title, content } = h.note.mock.calls[0]![0 as never] as {
      title: string;
      content: string;
    };
    expect(title).toMatch(/word…$/);
    expect(title.length).toBeLessThanOrEqual(121);
    expect(content).toBe(h.capture.content);
  });

  it('makes a bookmark of a link, and refuses one without a link', async () => {
    await expect(processCapture('default', 'cap_1', 'bookmark')).rejects.toThrow('no link');
    expect(h.broadcast).not.toHaveBeenCalled();

    h.capture.url = 'https://example.com/a';
    await processCapture('default', 'cap_1', 'bookmark');
    expect(h.bookmark).toHaveBeenCalledWith(
      expect.objectContaining({ url: 'https://example.com/a', title: 'Buy milk' })
    );
  });

  it('makes nothing when it is discarded, was handled before or is not there', async () => {
    await processCapture('default', 'cap_1', 'discarded');
    expect(h.broadcast).toHaveBeenCalledTimes(1);

    h.broadcast.mockClear();
    h.capture.processed = true;
    await processCapture('default', 'cap_1', 'note');
    expect(await processCapture('default', 'other', 'note')).toBeNull();
    expect(h.broadcast).not.toHaveBeenCalled();
    expect(h.note).not.toHaveBeenCalled();
    expect(h.task).not.toHaveBeenCalled();
  });
});

describe('capture tools', () => {
  it('lists the inbox', async () => {
    const { success, result } = await executeCaptureTool('list_captures', {});
    expect(success).toBe(true);
    expect(result).toMatchObject({ total: 1, captures: [{ id: 'cap_1', content: 'Buy milk' }] });
  });

  it('lists only the start of a long capture', async () => {
    h.capture.content = 'x'.repeat(5000);
    const { result } = await executeCaptureTool('list_captures', {});
    expect(result).toMatchObject({ captures: [{ content: 'x'.repeat(500), truncated: true }] });
  });

  it('turns a capture into a task', async () => {
    expect(await executeCaptureTool('process_capture', { captureId: 'cap_1', as: 'task' })).toEqual(
      { success: true, result: { message: 'Capture saved as a task.', itemId: 'task-1' } }
    );
  });

  it('says what the capture became earlier', async () => {
    Object.assign(h.capture, { processed: true, processedAsType: 'note', processedAsId: 'n-9' });
    expect(await executeCaptureTool('process_capture', { captureId: 'cap_1', as: 'task' })).toEqual(
      { success: true, result: { message: 'Capture saved as a note.', itemId: 'n-9' } }
    );
  });

  it.each([
    [{ captureId: 'cap_1', as: 'event' }, 'as must be'],
    [{ captureId: 'other', as: 'note' }, 'not found'],
    [{ captureId: 'cap_1', as: 'bookmark' }, 'no link'],
  ])('reports what is wrong with %j', async (args, message) => {
    const answer = await executeCaptureTool('process_capture', args);
    expect(answer.success).toBe(false);
    expect(answer.error).toContain(message);
  });
});
