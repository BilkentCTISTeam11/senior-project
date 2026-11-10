import { issueKey, roomOpeningsAboveCeiling, type PlacementIssue } from '@keyif/scene-engine';
import type { RoomDocument } from '@keyif/scene-schema';
import { create } from 'zustand';

/**
 * Task 59: issue notices that fade. An issue is "fresh" for `ISSUE_NOTICE_MS` after it first appears; only fresh issues
 * show a pill and an item marker (besides the open panel, hover and selection). The state lives here, apart from
 * `editor.store`, so the view-only freshness never touches the editor's history, saves or shadow refresh.
 */
export const ISSUE_NOTICE_MS = 8000;
/** A pill that expires fades out for this long before it unmounts (its marker goes at once). */
export const ISSUE_LEAVE_MS = 300;

/**
 * An issue's identity for the notices: the engine's `issueKey` (code, sorted item ids, runId, reason, key) plus
 * `details.kind` (CHAIR_UNDER_TABLE vs ITEM_OVERLAP). Severity is left out on purpose: a re-toned issue is the same one.
 */
export const issueNoticeKey = (issue: Pick<PlacementIssue, 'code' | 'itemIds' | 'details'>): string =>
  `${issueKey(issue)}|${issue.details?.kind ?? ''}`;

export interface IssueSyncContext {
  /** `editor.store.loadSeq`: a change means a design was (re)loaded. */
  loadSeq: number;
  /** `editor.store.issueBaselineSeq`: a change means a save or room relevel revalidated the scene. */
  baselineSeq: number;
  dragging: boolean;
}

export interface IssueNoticeData {
  /** Fresh key → expiry (epoch ms). */
  fresh: Record<string, number>;
  /** Key → when it became fresh (newest pills first). */
  since: Record<string, number>;
  /** Expired keys fading out → removal time (epoch ms). */
  leaving: Record<string, number>;
  paused: boolean;
  /** Keys of the last evaluated validation; null before the first one. */
  known: string[] | null;
  loadSeq: number | null;
  baselineSeq: number | null;
  /** The issues that became fresh in the last diff, for one polite announcement; `seq` changes per announcement. */
  announcement: { issues: PlacementIssue[]; seq: number } | null;
  /** The entry a pill tap asked the panel to scroll to. */
  target: { key: string; seq: number } | null;
}

export const emptyNotices = (): IssueNoticeData => ({
  fresh: {},
  since: {},
  leaving: {},
  paused: false,
  known: null,
  loadSeq: null,
  baselineSeq: null,
  announcement: null,
  target: null,
});

const without = (record: Record<string, number>, keep: (key: string) => boolean): Record<string, number> =>
  Object.fromEntries(Object.entries(record).filter(([key]) => keep(key)));

/**
 * The one diff rule. A key not in the previous set becomes fresh; a persisting key is unchanged; a key that disappears
 * is dropped (and one that comes back later is new). A changed `loadSeq` is a quiet baseline that also clears what was
 * fresh; a changed `baselineSeq` (save, room relevel) is a baseline too, but keeps what is still fresh. While dragging
 * nothing is evaluated: the pre-drag set stays the reference for the settled validation.
 */
export function syncNotices(
  state: IssueNoticeData,
  issues: readonly PlacementIssue[],
  ctx: IssueSyncContext,
  now: number,
): IssueNoticeData {
  if (ctx.dragging && state.known !== null && state.loadSeq === ctx.loadSeq) {
    // Record a mid-drag baseline bump (save, relevel) without touching `known`: the settle diff stays a normal diff.
    return state.baselineSeq === ctx.baselineSeq ? state : { ...state, baselineSeq: ctx.baselineSeq };
  }
  const keys = issues.map(issueNoticeKey);
  const present = new Set(keys);
  if (state.known === null || state.loadSeq !== ctx.loadSeq) {
    return {
      ...state,
      fresh: {},
      since: {},
      leaving: {},
      known: [...present],
      loadSeq: ctx.loadSeq,
      baselineSeq: ctx.baselineSeq,
    };
  }
  const baseline = state.baselineSeq !== ctx.baselineSeq;
  const previous = new Set(state.known);
  // The same issues again (a scene change that left them as they were): nothing to do.
  if (!baseline && previous.size === present.size && [...present].every((key) => previous.has(key))) return state;
  const fresh = without(state.fresh, (key) => present.has(key));
  const since = without(state.since, (key) => present.has(key));
  const leaving = without(state.leaving, (key) => present.has(key));
  const added: PlacementIssue[] = [];
  if (!baseline) {
    issues.forEach((issue, index) => {
      const key = keys[index]!;
      if (previous.has(key) || key in fresh) return;
      fresh[key] = now + ISSUE_NOTICE_MS;
      since[key] = now;
      delete leaving[key];
      added.push(issue);
    });
  }
  return {
    ...state,
    fresh,
    since,
    leaving,
    known: [...present],
    baselineSeq: ctx.baselineSeq,
    announcement: added.length > 0 ? { issues: added, seq: (state.announcement?.seq ?? 0) + 1 } : state.announcement,
  };
}

/** Moves expired fresh keys to `leaving` and drops finished fades. Nothing fresh expires while paused. */
export function expireNotices(state: IssueNoticeData, now: number): IssueNoticeData {
  const fresh = { ...state.fresh };
  const leaving = without(state.leaving, (key) => state.leaving[key]! > now);
  let changed = Object.keys(leaving).length !== Object.keys(state.leaving).length;
  if (!state.paused) {
    for (const [key, expiry] of Object.entries(state.fresh)) {
      // A timer that fires a few ms early must not leave the key fresh forever.
      if (expiry > now + 5) continue;
      delete fresh[key];
      leaving[key] = now + ISSUE_LEAVE_MS;
      changed = true;
    }
  }
  return changed ? { ...state, fresh, leaving } : state;
}

/** Pausing freezes every expiry; resuming gives every fresh key the full `ISSUE_NOTICE_MS` again (WCAG 2.2.1). */
export function pauseNotices(state: IssueNoticeData, paused: boolean, now: number): IssueNoticeData {
  if (state.paused === paused) return state;
  if (paused) return { ...state, paused };
  return {
    ...state,
    paused,
    fresh: Object.fromEntries(Object.keys(state.fresh).map((key) => [key, now + ISSUE_NOTICE_MS])),
  };
}

/** When the single timeout should fire next (the earliest fresh expiry unless paused, or a fade's end), or null. */
export function nextNoticeDeadline(state: IssueNoticeData): number | null {
  const times = [...Object.values(state.leaving), ...(state.paused ? [] : Object.values(state.fresh))];
  return times.length > 0 ? Math.min(...times) : null;
}

/**
 * Item ids whose marker (3D footprint ring, 2D red stroke) shows: a fresh issue's items, every issue's items while the
 * panel is open, and the hovered or selected item's own issues. Read-only views (shared, outdated scene) show none.
 */
export function visibleIssueIds(
  issues: readonly PlacementIssue[],
  fresh: Readonly<Record<string, number>>,
  view: { panelOpen: boolean; hoveredId: string | null; selectedId: string | null; readOnly: boolean },
): { blocked: Set<string>; warned: Set<string> } {
  const blocked = new Set<string>();
  const warned = new Set<string>();
  if (view.readOnly) return { blocked, warned };
  for (const issue of issues) {
    if (issue.itemIds.length === 0) continue;
    const target = issue.severity === 'BLOCK' ? blocked : warned;
    const all = view.panelOpen || issueNoticeKey(issue) in fresh;
    for (const id of issue.itemIds)
      if (all || id === view.hoveredId || id === view.selectedId) target.add(id);
  }
  return { blocked, warned };
}

/** One row of the issues panel. An `OPENING_ABOVE_CEILING` issue lists one entry per opening. */
export interface IssueEntry {
  key: string;
  issue: PlacementIssue;
  /** The door/window the entry names (OPENING_ABOVE_CEILING only). */
  opening?: { id: string; type: string; wallIndex: number };
}

export function issueEntries(
  issues: readonly PlacementIssue[],
  room: Pick<RoomDocument, 'openings' | 'ceilingHeight'> | null,
): IssueEntry[] {
  const entries: IssueEntry[] = [];
  for (const issue of issues) {
    const key = issueNoticeKey(issue);
    const openings = issue.code === 'OPENING_ABOVE_CEILING' && room ? roomOpeningsAboveCeiling(room) : [];
    if (openings.length === 0) entries.push({ key, issue });
    else
      for (const o of openings)
        entries.push({ key: `${key}#${o.id}`, issue, opening: { id: o.id, type: o.type, wallIndex: o.wallIndex } });
  }
  return entries;
}

/** The badge and the button name count panel entries (BLOCKs, then warnings). */
export function entryCounts(entries: readonly IssueEntry[]): { blocks: number; warnings: number } {
  const blocks = entries.filter((entry) => entry.issue.severity === 'BLOCK').length;
  return { blocks, warnings: entries.length - blocks };
}

interface IssueNoticeActions {
  sync: (issues: readonly PlacementIssue[], ctx: IssueSyncContext, now?: number) => void;
  expire: (now?: number) => void;
  setPaused: (paused: boolean, now?: number) => void;
  /** A pill tap: the panel scrolls to this entry. */
  focusEntry: (key: string) => void;
  reset: () => void;
}

export const useIssueNoticeStore = create<IssueNoticeData & IssueNoticeActions>()((set) => ({
  ...emptyNotices(),
  sync: (issues, ctx, now = Date.now()) => set((s) => syncNotices(s, issues, ctx, now)),
  expire: (now = Date.now()) => set((s) => expireNotices(s, now)),
  setPaused: (paused, now = Date.now()) => set((s) => pauseNotices(s, paused, now)),
  focusEntry: (key) => set((s) => ({ target: { key, seq: (s.target?.seq ?? 0) + 1 } })),
  reset: () => set(emptyNotices()),
}));
