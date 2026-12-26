/** The groups of the account, in the shape the channel routes return. */

import type { GroupMetadata, WASocket } from '@whiskeysockets/baileys';
import { jidUser, withoutDevice } from './jid.js';

const CACHE_MS = 5 * 60_000;

export type WhatsAppGroup = ReturnType<typeof toGroup>;

export function toGroup(g: GroupMetadata) {
  const participants = g.participants ?? [];
  return {
    id: g.id,
    subject: g.subject ?? '',
    description: g.desc ?? null,
    participantCount: participants.length,
    createdAt: g.creation ?? null,
    owner: g.owner ? withoutDevice(g.owner) : null,
    isAnnounceGroup: g.announce ?? false,
    isLocked: g.restrict ?? false,
    isCommunity: g.isCommunity === true,
    isCommunityAnnounce: g.isCommunityAnnounce === true,
    linkedParent: g.linkedParent ?? null,
    participants: participants.map((p) => ({
      jid: withoutDevice(p.id),
      phone: jidUser(p.id),
      isAdmin: p.admin === 'admin' || p.admin === 'superadmin',
      isSuperAdmin: p.admin === 'superadmin',
    })),
  };
}

/** Asks WhatsApp at most once in five minutes: frequent calls look like a bot. */
export class GroupList {
  private cached: { at: number; groups: Promise<WhatsAppGroup[]> } | null = null;

  get(sock: WASocket): Promise<WhatsAppGroup[]> {
    if (this.cached && Date.now() - this.cached.at < CACHE_MS) return this.cached.groups;
    const groups = sock.groupFetchAllParticipating().then((all) => Object.values(all).map(toGroup));
    const entry = { at: Date.now(), groups };
    this.cached = entry;
    groups.catch(() => {
      if (this.cached === entry) this.cached = null;
    });
    return groups;
  }

  clear(): void {
    this.cached = null;
  }
}
