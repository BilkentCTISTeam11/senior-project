import { type TFunction } from 'i18next';
import { type PlacementIssue } from '@keyif/scene-engine';
import { recessIssueKey } from './recessNotices';

/**
 * Localised text for an engine issue; the engine's English message is the fallback. `recessGuestIds`
 * (CV2-09b1) are the placed items that currently resolve a recess depth: an `ANCHOR_SURFACE` issue
 * that involves one of them gets the recess corrective text. It is empty while the gate is off.
 */
export function issueText(
  t: TFunction,
  issue: PlacementIssue,
  recessGuestIds?: ReadonlySet<string>,
): string {
  const recessKey = recessIssueKey(issue, issue.itemIds.some((id) => recessGuestIds?.has(id)));
  const key =
    recessKey ??
    (issue.code === 'ITEM_OVERLAP' && issue.details?.kind === 'chair-under-table'
      ? 'editor.issues.CHAIR_UNDER_TABLE'
      : issue.code === 'RUN_OPENING_CONFLICT' && issue.details?.kind === 'window'
        ? 'editor.issues.RUN_OPENING_CONFLICT_WINDOW'
        : // The design-wide built-in limit names no item; the per-module one names its host.
          issue.code === 'SLOT_LIMIT' && issue.itemIds.length === 0
          ? 'editor.issues.SLOT_LIMIT_DESIGN'
          : `editor.issues.${issue.code}`);
  return t(key, { ...issue.details, defaultValue: issue.message });
}

/**
 * One entry per host for the stacked `recess-overlap` BLOCKs (up to six pairs for four openings): they
 * merge into a single issue that lists every item involved. Every other issue passes through untouched
 * and keeps its position. `hostOf` maps a guest id to its host id.
 */
export function groupIssues(
  issues: readonly PlacementIssue[],
  hostOf: (guestId: string) => string | undefined,
): PlacementIssue[] {
  const grouped = new Map<string, PlacementIssue>();
  const result: PlacementIssue[] = [];
  for (const issue of issues) {
    if (issue.code !== 'ANCHOR_SURFACE' || issue.details?.reason !== 'recess-overlap') {
      result.push(issue);
      continue;
    }
    const key = hostOf(issue.itemIds[0] ?? '') ?? issue.itemIds[0] ?? '';
    const existing = grouped.get(key);
    if (!existing) {
      const first: PlacementIssue = {
        ...issue,
        itemIds: [...issue.itemIds],
        details: { ...issue.details, pairs: 1 },
      };
      grouped.set(key, first);
      result.push(first);
      continue;
    }
    existing.itemIds = [...new Set([...existing.itemIds, ...issue.itemIds])].sort();
    existing.details = { ...existing.details, pairs: Number(existing.details?.pairs ?? 1) + 1 };
  }
  return result;
}
