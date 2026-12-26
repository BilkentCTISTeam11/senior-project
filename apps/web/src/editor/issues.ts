import { type TFunction } from 'i18next';
import { DRAPE_SURFACE_REASONS, nicheDepthMax, type PlacementIssue } from '@keyif/scene-engine';
import { recessIssueKey } from './recessNotices';

/** LV-8k: a text with `{{maxCm}}` (a niche limit) never prints it literally, whichever renderer shows the issue. */
const DEFAULT_ISSUE_CAP_CM = Math.round(nicheDepthMax({ floorPolygon: [] }, 0) * 100);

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
    // 66-E E6a: the draped-bedding reasons of an ANCHOR_SURFACE issue (drape-offset, drape-rotation, fold-invalid, fold-required, fold-fit, drape-undersize, drape-host) have their own copy.
    (issue.code === 'ANCHOR_SURFACE' && typeof issue.details?.reason === 'string' && DRAPE_SURFACE_REASONS.has(issue.details.reason as never)
      ? `editor.surface.${issue.details.reason}`
      : issue.code === 'ITEM_OVERLAP' && issue.details?.kind === 'chair-under-table'
      ? 'editor.issues.CHAIR_UNDER_TABLE'
      : issue.code === 'ITEM_OVERLAP' && issue.details?.kind === 'chair-table-leg'
        ? 'editor.issues.CHAIR_TABLE_LEG'
      : issue.code === 'CAPTURED_PAIR_OVERLAP' && issue.details?.duplicate
        ? 'editor.issues.CAPTURED_PAIR_DUPLICATE'
      : issue.code === 'ITEM_OVERLAP' && issue.details?.kind === 'wall'
        ? 'editor.issues.ITEM_OVERLAP_WALL'
      : issue.code === 'ITEM_OVERLAP' && issue.details?.kind === 'wall-floor'
        ? 'editor.issues.ITEM_OVERLAP_WALL_FLOOR'
      : issue.code === 'VERTICAL_BOUNDARY' && issue.details?.reason === 'above-ceiling'
        ? 'editor.issues.VERTICAL_BOUNDARY_ABOVE'
      : issue.code === 'CURTAIN_NOT_ON_RAIL' && issue.details?.reason === 'legacy-anchor'
        ? 'editor.issues.CURTAIN_LEGACY_ANCHOR'
      : issue.code === 'RUN_OPENING_CONFLICT' && issue.details?.kind === 'window'
        ? 'editor.issues.RUN_OPENING_CONFLICT_WINDOW'
        : // The design-wide built-in limit names no item; the per-module one names its host.
          issue.code === 'SLOT_LIMIT' && issue.itemIds.length === 0
          ? 'editor.issues.SLOT_LIMIT_DESIGN'
          : `editor.issues.${issue.code}`);
  // CV2-04g (S2b): the clearance copy reads `{{need}}` / `{{have}}`; the engine's details carry `depthCm` / `availableCm`.
  const clearance =
    typeof issue.details?.depthCm === 'number' && typeof issue.details?.availableCm === 'number'
      ? { need: issue.details.depthCm, have: issue.details.availableCm }
      : {};
  return t(key, { maxCm: DEFAULT_ISSUE_CAP_CM, ...issue.details, ...clearance, defaultValue: issue.message });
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

/** The BLOCKs of a `PLACEMENT_BLOCKED` response body (`details.issues`, the server's `blockedDetails`). */
function blocksOf(details: unknown): PlacementIssue[] {
  const issues = (details as { issues?: unknown } | null | undefined)?.issues;
  if (!Array.isArray(issues)) return [];
  return issues.filter(
    (issue): issue is PlacementIssue =>
      typeof issue === 'object' &&
      issue !== null &&
      (issue as PlacementIssue).severity === 'BLOCK' &&
      typeof (issue as PlacementIssue).code === 'string' &&
      Array.isArray((issue as PlacementIssue).itemIds),
  );
}

/** GENEL-25: every reason sent is a product that is not available. One withdrawn meanwhile is still fine to the editor, so its issues panel may be empty. */
export function onlyWithdrawn(details: unknown): boolean {
  const blocks = blocksOf(details);
  return blocks.length > 0 && blocks.every((issue) => issue.code === 'UNKNOWN_PRODUCT');
}

/**
 * Task 61 (S7): the localised text of the first BLOCK in a `PLACEMENT_BLOCKED` response body, or null when the body
 * carries none, so the save error names the real problem instead of the generic "overlaps a wall, a door or another product".
 * GENEL-25: products withdrawn before their first save are named (`nameOf` an item), so the person knows what to remove.
 */
export function blockedSaveReason(t: TFunction, details: unknown, nameOf?: (itemId: string) => string | undefined): string | null {
  const blocks = blocksOf(details);
  const block = blocks[0];
  if (block?.code === 'UNKNOWN_PRODUCT') {
    const ids = blocks.filter((issue) => issue.code === 'UNKNOWN_PRODUCT').flatMap((issue) => issue.itemIds);
    const names = [...new Set(ids.flatMap((id) => nameOf?.(id) ?? []))];
    if (names.length > 0) return t('editor.withdrawnBeforeSave', { names: names.join(', ') });
  }
  return block ? issueText(t, { ...block, message: typeof block.message === 'string' ? block.message : '' }) : null;
}

/**
 * Task 61-H: the room save's `OPENING_ABOVE_CEILING` (400) body as text: the title, the fix and one line per door or
 * window (`details { ceilingCm, openings: [{ type, wallIndex, headCm }] }`).
 */
export function openingAboveCeilingText(t: TFunction, details: unknown): string {
  const d = (details ?? {}) as { ceilingCm?: number; openings?: { type?: string; wallIndex?: number; headCm?: number }[] };
  const lines = (d.openings ?? []).map((o) =>
    t('editor.roomHeight.errorOpening', {
      type: t(`editor.openingTypes.${o.type ?? 'OPENING'}`),
      wall: (o.wallIndex ?? 0) + 1,
      headCm: o.headCm ?? '',
    }),
  );
  return [t('editor.roomHeight.openingsAboveTitle', { ceilingCm: d.ceilingCm ?? '' }), ...lines].join(' ');
}
