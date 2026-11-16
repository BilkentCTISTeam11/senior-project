import { createHash } from 'node:crypto';

/** P3-7 Rev 4 (docs/tasks/mobile/P3-7-home-wide-design.md): at most this many live sets per home. */
export const HOME_DESIGN_LIMITS = { setsPerHome: 5 } as const;

/**
 * Bumped whenever the skip rules, the cap or the wire shape of `GET /home-designs/:id/contents` change. Its own constant: the ETag of
 * `GET /homes/:id/contents` (`CONTENTS_ETAG_VERSION`, v1) is a different recipe and stays as it is.
 */
export const HOME_DESIGN_CONTENTS_ETAG_VERSION = 'hd1';

/** One placed, live space of the level with the versions the set's contents ETag needs (timestamps as Postgres text: full precision). */
export interface SetContentsSpaceRow {
  spaceId: string;
  roomId: string;
  roomUpdatedAt: string;
  /** The set's live member design of the room, null when the room has none (it then shows the raw scan, not another design). */
  memberId: string | null;
  memberVersion: number | null;
  memberUpdatedAt: string | null;
}

/**
 * Recipe: sha256 over the version constant, set id, level id and one line per space (sorted by space id):
 * `spaceId|roomId|rooms.updated_at|memberId|member.version|member.updated_at` (blank without a member). Only THIS set's members count, so a save
 * of another set's design or of a standalone design of the room never moves it; a member save, an ensure-member and a room change do.
 */
export function homeDesignContentsEtag(setId: string, levelId: string, spaces: readonly SetContentsSpaceRow[]): string {
  const hash = createHash('sha256');
  hash.update(`${HOME_DESIGN_CONTENTS_ETAG_VERSION}\nset:${setId}\nlevel:${levelId}\n`);
  for (const s of [...spaces].sort((a, b) => (a.spaceId < b.spaceId ? -1 : a.spaceId > b.spaceId ? 1 : 0))) {
    hash.update(`${s.spaceId}|${s.roomId}|${s.roomUpdatedAt}|${s.memberId ?? ''}|${s.memberVersion ?? ''}|${s.memberUpdatedAt ?? ''}\n`);
  }
  return `"${hash.digest('hex').slice(0, 32)}"`;
}

/** Pure: how many of the standalone designs a create would adopt, newest per room (rows already ordered newest first). */
export function newestPerRoom<T extends { roomId: string }>(rowsNewestFirst: readonly T[]): T[] {
  const seen = new Set<string>();
  const out: T[] = [];
  for (const r of rowsNewestFirst) {
    if (seen.has(r.roomId)) continue;
    seen.add(r.roomId);
    out.push(r);
  }
  return out;
}
