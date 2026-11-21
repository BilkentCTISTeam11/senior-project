import { type PlacementIssue } from '@keyif/scene-engine';

/**
 * CV2-09b1: the one pure mapper from an engine recess/support/graph reason to a TR/EN copy key. It
 * serves the picker/refusal notices and the validation issue UI (`issueText`), so both say the same
 * thing and never show a raw engine reason or a task id.
 *
 * Recess-only reasons (`recess-*`, `cutout-*`) can only occur with a positive-depth guest, so they are
 * always mapped. The shared support/graph reasons (`base-height`, `geometry`, `missing-host`, ...) also
 * occur for ordinary guests; the issue UI maps them only in a recess context, which keeps every
 * ordinary message exactly as it was while the gate is off.
 */
const RECESS_ONLY: Readonly<Record<string, string>> = {
  'recess-depth': 'editor.recess.reasons.depth',
  'recess-shape': 'editor.recess.reasons.shape',
  'recess-margin': 'editor.recess.reasons.margin',
  'recess-clearance': 'editor.recess.reasons.clearance',
  'recess-host-disabled': 'editor.recess.reasons.hostDisabled',
  'recess-wall-host': 'editor.recess.reasons.wallHost',
  'recess-overlap': 'editor.recess.reasons.overlap',
  'recess-slab': 'editor.recess.reasons.slab',
  'cutout-size': 'editor.recess.reasons.size',
  'cutout-limit': 'editor.recess.reasons.limit',
};

/** CV2-04g: ceiling copy per engine reason (the worktop copy above names worktops). Shared by the placement notices and the issues panel. */
export const CEILING_RECESS_NOTICE: Readonly<Record<string, string>> = {
  'recess-depth': 'editor.recess.ceiling.depth',
  'recess-shape': 'editor.recess.ceiling.shape',
  'recess-margin': 'editor.recess.ceiling.margin',
  'recess-clearance': 'editor.recess.ceiling.clearance',
  'recess-overlap': 'editor.recess.ceiling.overlap',
  'recess-slab': 'editor.recess.ceiling.slab',
  'cutout-limit': 'editor.recess.ceiling.limit',
  'cutout-size': 'editor.recess.ceiling.size',
};

const SHARED: Readonly<Record<string, string>> = {
  'base-height': 'editor.recess.reasons.height',
  geometry: 'editor.recess.reasons.support',
  footprint: 'editor.recess.reasons.support',
  'no-support': 'editor.recess.reasons.support',
  hole: 'editor.recess.reasons.support',
  uneven: 'editor.recess.reasons.support',
  // A nested or non-FLOOR/WALL parent is the existing "cannot go on another surface" message.
  'invalid-host': 'editor.surface.nested',
  'missing-host': 'editor.recess.reasons.host',
  'unknown-host': 'editor.recess.reasons.host',
  'ambiguous-host': 'editor.recess.reasons.host',
  'ambiguous-guest': 'editor.recess.reasons.host',
  'self-host': 'editor.recess.reasons.host',
  'unknown-product': 'editor.recess.reasons.host',
};

/**
 * Copy key for a recess query failure (`recessPlacement` / `RecessFailureReason`). `null` means the
 * reason has no recess copy: `not-recessed` (the guest is ordinary, use the ordinary path), an
 * ordinary-only reason such as `host-disabled`, or an unknown string.
 */
export function recessNoticeKey(reason: string | null | undefined): string | null {
  if (!reason) return null;
  return RECESS_ONLY[reason] ?? SHARED[reason] ?? null;
}

/**
 * Copy key for a validation issue, or `null` to keep the existing issue text. Capability downgrade
 * (`SURFACE_HOST_NO_LONGER_ALLOWED`) and `ITEM_OVERLAP` deliberately keep their existing issue keys.
 */
export function recessIssueKey(issue: PlacementIssue, recessContext: boolean): string | null {
  if (issue.code !== 'ANCHOR_SURFACE') return null;
  const reason = issue.details?.reason;
  if (typeof reason !== 'string') return null;
  // CV2-04g: a ceiling-host issue (the engine tags it `details.host = 'ceiling'`) says ceiling, not worktop.
  if (issue.details?.host === 'ceiling' && CEILING_RECESS_NOTICE[reason]) return CEILING_RECESS_NOTICE[reason]!;
  return RECESS_ONLY[reason] ?? (recessContext ? (SHARED[reason] ?? null) : null);
}
