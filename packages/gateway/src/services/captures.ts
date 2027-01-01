/**
 * What becomes of a captured thought: a task, a note, a bookmark, or nothing.
 */

import { BookmarksRepository } from '../db/repositories/bookmarks.js';
import {
  CapturesRepository,
  type Capture,
  type ProcessedAsType,
} from '../db/repositories/captures.js';
import { NotesRepository } from '../db/repositories/notes.js';
import { TasksRepository } from '../db/repositories/tasks.js';
import { ValidationError } from '../middleware/validation.js';
import { wsGateway } from '../ws/server.js';

const MAX_TITLE_LENGTH = 120;

/** The first line, cut at a word when it is too long for a title. */
function titleOf(content: string): string {
  const line = content.trim().split(/\r?\n/, 1)[0]!.trim();
  const characters = [...line];
  if (characters.length <= MAX_TITLE_LENGTH) return line;
  const cut = characters.slice(0, MAX_TITLE_LENGTH).join('');
  return `${cut.replace(/\s+\S*$/, '')}…`;
}

async function makeItem(
  userId: string,
  capture: Capture,
  as: ProcessedAsType
): Promise<string | undefined> {
  const { content, tags, url } = capture;
  const title = titleOf(content);
  const rest = content.trim() === title ? undefined : content;
  switch (as) {
    case 'task':
      return (await new TasksRepository(userId).create({ title, description: rest, tags })).id;
    case 'note':
      return (await new NotesRepository(userId).create({ title, content, tags })).id;
    case 'bookmark': {
      if (!url) {
        throw new ValidationError([
          { path: ['processedAsType'], message: 'there is no link in this capture' },
        ]);
      }
      const bookmark = await new BookmarksRepository(userId).create({
        url,
        title,
        description: rest,
        tags,
      });
      return bookmark.id;
    }
    case 'discarded':
      return undefined;
  }
}

/** Gives the capture, or null when there is none. One that was handled before stays as it is. */
export async function processCapture(
  userId: string,
  id: string,
  as: ProcessedAsType
): Promise<Capture | null> {
  let itemId: string | undefined;
  let changed = false;
  const capture = await new CapturesRepository(userId).process(id, as, async (found) => {
    itemId = await makeItem(userId, found, as);
    changed = true;
    return itemId;
  });
  if (changed) {
    wsGateway.broadcast('data:changed', { entity: 'capture', action: 'updated', id });
    if (as !== 'discarded') {
      wsGateway.broadcast('data:changed', { entity: as, action: 'created', id: itemId });
    }
  }
  return capture;
}

/** Says where a capture is now. */
export function captureOutcome(capture: Capture): string {
  return capture.processedAsType === 'discarded'
    ? 'Capture discarded.'
    : `Capture saved as a ${capture.processedAsType}.`;
}
