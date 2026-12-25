import { describe, expect, it } from 'vitest';
import type { TFunction } from 'i18next';
import type { IssueCode, PlacementIssue } from '@keyif/scene-engine';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import { blockedSaveReason, groupIssues, issueText } from './issues';

/** A tiny translator: the key, or the default value when the key is the generic issue key. */
const t = ((key: string, options?: { defaultValue?: string }) => `${key}|${options?.defaultValue ?? ''}`) as unknown as TFunction;

const overlap = (a: string, b: string): PlacementIssue => ({
  code: 'ANCHOR_SURFACE',
  severity: 'BLOCK',
  itemIds: [a, b],
  message: 'Two recessed items overlap.',
  details: { reason: 'recess-overlap' },
});

describe('issueText', () => {
  it('uses the recess copy for recess reasons and for shared reasons of a recessed guest only', () => {
    const base: PlacementIssue = {
      code: 'ANCHOR_SURFACE',
      severity: 'BLOCK',
      itemIds: ['g', 'h'],
      message: 'This item needs a valid supporting surface.',
      details: { reason: 'base-height' },
    };
    expect(issueText(t, base)).toBe('editor.issues.ANCHOR_SURFACE|This item needs a valid supporting surface.');
    expect(issueText(t, base, new Set(['x']))).toBe('editor.issues.ANCHOR_SURFACE|This item needs a valid supporting surface.');
    expect(issueText(t, base, new Set(['g']))).toContain('editor.recess.reasons.height|');
    expect(issueText(t, overlap('a', 'b'))).toContain('editor.recess.reasons.overlap|');
  });

  it('keeps the existing chair-under-table and capability keys', () => {
    expect(
      issueText(t, { code: 'ITEM_OVERLAP', severity: 'WARNING', itemIds: ['a'], message: 'm', details: { kind: 'chair-under-table' } }),
    ).toContain('editor.issues.CHAIR_UNDER_TABLE|');
    expect(
      issueText(t, { code: 'SURFACE_HOST_NO_LONGER_ALLOWED', severity: 'WARNING', itemIds: ['a'], message: 'm', details: { kind: 'recess' } }, new Set(['a'])),
    ).toContain('editor.issues.SURFACE_HOST_NO_LONGER_ALLOWED|');
  });
});

describe('groupIssues', () => {
  const hostOf = (id: string) => (id.startsWith('x') ? 'host-x' : 'host-y');

  it('merges the stacked recess-overlap BLOCKs of one host into a single entry', () => {
    const issues = [overlap('y1', 'y2'), overlap('y1', 'y3'), overlap('y2', 'y3')];
    const grouped = groupIssues(issues, hostOf);
    expect(grouped).toHaveLength(1);
    expect(grouped[0]!.itemIds).toEqual(['y1', 'y2', 'y3']);
    expect(grouped[0]!.details).toMatchObject({ reason: 'recess-overlap', pairs: 3 });
    expect(issues[0]!.itemIds).toEqual(['y1', 'y2']); // the input is not mutated
    expect(issues[0]!.details).toEqual({ reason: 'recess-overlap' });
  });

  it('keeps one entry per host and leaves every other issue, in order', () => {
    const other: PlacementIssue = { code: 'ROOM_BOUNDARY', severity: 'BLOCK', itemIds: ['y1'], message: 'out' };
    const grouped = groupIssues([overlap('x1', 'x2'), other, overlap('y1', 'y2'), overlap('x1', 'x3')], hostOf);
    expect(grouped.map((i) => i.code)).toEqual(['ANCHOR_SURFACE', 'ROOM_BOUNDARY', 'ANCHOR_SURFACE']);
    expect(grouped[0]!.itemIds).toEqual(['x1', 'x2', 'x3']);
    expect(grouped[2]!.itemIds).toEqual(['y1', 'y2']);
    expect(groupIssues([], hostOf)).toEqual([]);
  });

  it('expects several BLOCKs per guest and does not merge other surface reasons', () => {
    const margin: PlacementIssue = { ...overlap('y1', 'h'), details: { reason: 'recess-margin' } };
    const hostDisabled: PlacementIssue = { ...overlap('y1', 'h'), details: { reason: 'recess-host-disabled' } };
    expect(groupIssues([margin, hostDisabled, overlap('y1', 'y2')], hostOf)).toHaveLength(3);
  });
});

/**
 * CV3-03c phone round 2: every code the engine can put in a `PlacementIssue` has its own tr and en text (the owner saw
 * the engine's English "There is a gap at this kitchen corner."). `satisfies Record<IssueCode, true>` makes typecheck
 * fail when the engine adds a code that is not listed here.
 */
const ISSUE_CODES = {
  ROOM_BOUNDARY: true, VERTICAL_BOUNDARY: true, STEP_STRADDLE: true, ANCHOR_SURFACE: true, ANCHOR_NO_LONGER_ALLOWED: true,
  SURFACE_HOST_NO_LONGER_ALLOWED: true, DOOR_SWING: true, DOOR_CLEARANCE: true, WALKWAY_CLEARANCE: true, ITEM_OVERLAP: true,
  CAPTURED_OVERLAP: true, CAPTURED_PAIR_OVERLAP: true, STRUCTURE_COLLISION: true, WALL_PENETRATION: true, OPENING_FRAME_COLLISION: true,
  CURTAIN_NOT_ON_WINDOW: true, WALL_ITEM_DETACHED: true, WALL_TOO_SHORT: true, CURTAIN_NOT_ON_RAIL: true, UNKNOWN_PRODUCT: true,
  RUN_UNKNOWN: true, RUN_ITEM_UNCONFIGURED: true, SLOT_HOST_INVALID: true, CORNER_NOT_RECIPROCAL: true, RUN_DUPLICATE_ID: true,
  RUN_ITEM_LIMIT: true, SLOT_DUPLICATE: true, SLOT_LIMIT: true, ITEM_DUPLICATE_ID: true, CONFIG_REQUIRED: true,
  CONFIG_TEMPLATE_UNKNOWN: true, CONFIG_LINE_UNAVAILABLE: true, CONFIG_REVISION_STALE: true, CONFIG_INVALID: true,
  CONFIG_REVISION_RETIRED: true, RUN_MODULE_NOT_TEMPLATE: true, SLOT_KEY_UNKNOWN: true, SLOT_GUEST_NOT_ACCEPTED: true,
  RUN_ITEM_UNPLACED: true, RUN_OFFSET_ORPHAN: true, RUN_KIND_MISMATCH: true, RUN_LINE_MIXED: true, RUN_MODULE_OVERLAP: true,
  RUN_PLINTH_MISMATCH: true, CORNER_INVALID: true, CORNER_MODULE_MISPLACED: true,
  CORNER_CONFLICT: true, SLOT_GUEST_IN_RUN: true, RUN_DETACHED: true, RUN_OVERFLOW: true, RUN_SPAN_OVERLAP: true,
  RUN_OPENING_CONFLICT: true, WALL_UNIT_OVER_WINDOW: true, RUN_STACK_CONFLICT: true, CORNER_MISMATCH: true,
  CORNER_COLLISION: true, BLIND_CORNER_CLEARANCE: true, RUN_GAP: true, CORNER_GAP: true, CORNER_DEAD: true,
  // Task 61 (merge of main c2d8d123): the room-height codes.
  TOO_TALL_FOR_ROOM: true, CEILING_ITEM_LOW: true, CEILING_ITEM_CLASH: true, OPENING_ABOVE_CEILING: true,
  RUN_PART_INVALID: true, WORKTOP_CUTOUT_UNCUT: true, WORKTOP_CORNER_OPEN: true, STORAGE_FRONT_BLOCKED: true,
  COMPOSITION_UNKNOWN: true, COMPOSITION_DUPLICATE_ID: true, COMPOSITION_MEMBER_MISMATCH: true, COMPOSITION_MEMBER_INVALID: true,
  COMPOSITION_INVALID: true, COMPOSITION_SYSTEM_UNKNOWN: true, COMPOSITION_SYSTEM_UNAVAILABLE: true, COMPOSITION_REVISION_STALE: true,
  COMPOSITION_REVISION_RETIRED: true, COMPOSITION_FINISH_MISMATCH: true, COMPOSITION_MEMBER_MISSING: true,
  COMPOSITION_LAYOUT_MISMATCH: true, COMPOSITION_SELF_OVERLAP: true, COMPOSITION_OPEN_END: true, COMPOSITION_UNEVEN_FLOOR: true,
  OPENING_PRODUCT_MISFIT: true, OPENING_PRODUCT_TYPE_MISMATCH: true, OPENING_PRODUCT_AS_ITEM: true, DOOR_SLIDE_CLEARANCE: true,
  OPENING_SLIDE_NO_SPACE: true, OPENING_POCKET_WALL_THIN: true, DOOR_POCKET_RUN_ITEM: true,
  PARAM_EXCLUSIVE: true,
  // CV2-21 layered curtain rails.
  CURTAIN_LAYER_DUPLICATE: true, CURTAIN_LAYER_STALE: true, CURTAIN_LAYER_UNASSIGNED: true, CURTAIN_LAYER_TIGHT: true,
  // CV2-16e0b catalogue-dependent param rules.
  PARAM_NOT_ALLOWED: true, PARAM_OUT_OF_RANGE: true, PARAM_OFF_STEP: true, HOST_KIND_NOT_ALLOWED: true,
  // CV2-25a1 skirting-v1 WARNINGs.
  BASEBOARD_WALL_UNRESOLVED: true, BASEBOARD_PROFILE_UNKNOWN: true,
  // ADR-1 stage 1b design layer.
  DESIGN_ZONE_ID_DUPLICATE: true, DESIGN_ZONES_OVER_CAP: true, DESIGN_VERTEX_LIMIT: true, DESIGN_ZONES_TOO_LARGE: true,
  DESIGN_ZONE_GEOMETRY: true, DESIGN_ZONE_OUTSIDE_ROOM: true, DESIGN_ZONE_OVERLAPS_FACT: true, DESIGN_ZONE_OVERLAPS_ZONE: true,
  DESIGN_ZONE_ORPHAN: true, DESIGN_FRAME_CONFLICT: true, WALL_ZONE_BLOCKS_OPENING: true, JOINERY_OVER_OPENING: true,
  DESIGN_CEILING_CONCEPT_CONFLICT: true, DESIGN_ZONE_PRODUCT_UNSUPPORTED: true,
  // LV-8e (8e-1): level and plane rules of finish zones.
  DESIGN_ZONE_SPANS_LEVELS: true, DESIGN_ZONE_SPANS_PLANES: true,
  // LV-8f (8f-1): wall zones, new walls, joinery boxes and their obstacles.
  WALL_ZONE_NICHE_OVER_OPENING: true, WALL_ZONE_NICHE_TOO_DEEP: true, NEW_WALL_BLOCKS_OPENING: true, NEW_WALL_OVERLAPS_SOLID: true, JOINERY_OVERLAPS_JOINERY: true,
  JOINERY_ITEM_OVERLAP: true, JOINERY_RUN_OVERLAP: true,
  // LV-8g (8g-1): the skylight.
  CEILING_OPENING_HOST_UNSUPPORTED: true, CEILING_OPENING_OVERLAPS_AREA: true, CEILING_OPENING_OVERLAPS_CUT: true, CEILING_OPENING_CLEARANCE: true,
  CEILING_OPENING_ITEM: true, CEILING_OPENING_STAIRWELL: true, CEILING_OPENING_NOT_TOP_STOREY: true, CEILING_OPENING_TOP_UNKNOWN: true, CEILING_OPENING_PRODUCT_SIZE: true,
  // LV-8f-4: the designed wall opening.
  WALL_OPENING_OVERLAPS_OPENING: true, WALL_OPENING_OVER_SOLID: true,
  // CV3-10: wall treatment recesses.
  RECESS_OUTSIDE_ZONE: true, RECESS_OVERLAP: true, RECESS_TOO_DEEP: true, RECESS_OVER_OPENING: true, RECESS_NEEDS_LINING: true,
  // PRO-V1-8: off-platform products.
  EXTERNAL_ITEM_INVALID: true,
  // CV3-11: light lines, recess lighting extras, stair lights (stubs until S2 / S7).
  LIGHT_LINE_HOST_MISMATCH: true, LIGHT_LINE_HOST_MISSING: true, LIGHT_COVE_NEEDS_LIP: true, LIGHT_COVE_DUPLICATE: true, LIGHT_LINE_OVER_OPENING: true, LIGHT_LINE_UNDER_FRAME: true, LIGHT_LINE_AT_WALL: true, LIGHT_LINE_LENGTH: true, LIGHT_SLOT_CROSSES_PLANE: true, RECESS_SHELF_LED_NO_SHELVES: true, RECESS_BACKGLOW_WITH_FINISH: true, STAIR_LIGHT_STAIR_MISSING: true, STAIR_LIGHT_NO_WALL: true, STAIR_LIGHT_DUPLICATE: true,
} as const satisfies Record<IssueCode, true>;

describe('issue texts (CV3-03c phone round 2)', () => {
  const resolve = (locale: Record<string, unknown>, key: string) =>
    key.split('.').reduce<unknown>((node, part) => (node as Record<string, unknown> | undefined)?.[part], locale);
  // The extra keys issueText picks for sub-kinds.
  const keys = [
    ...Object.keys(ISSUE_CODES),
    'CHAIR_UNDER_TABLE',
    'RUN_OPENING_CONFLICT_WINDOW',
    'SLOT_LIMIT_DESIGN',
    'VERTICAL_BOUNDARY_ABOVE',
    'CURTAIN_LEGACY_ANCHOR',
    'CAPTURED_PAIR_DUPLICATE',
  ].map((code) => `editor.issues.${code}`);
  // A plural text (OPENING_ABOVE_CEILING) is looked up by its `_other` form.
  const text = (locale: Record<string, unknown>, key: string) => resolve(locale, key) ?? resolve(locale, `${key}_other`);

  it.each([['tr', tr], ['en', en]] as const)('every engine issue code has a %s text', (_, locale) => {
    const missing = keys.filter((key) => typeof text(locale, key) !== 'string' || !(text(locale, key) as string).trim());
    expect(missing).toEqual([]);
  });

  it('shows a captured pair overlap with both names in the active language, the duplicate wording apart (M9-1d C3)', () => {
    const pair: PlacementIssue = {
      code: 'CAPTURED_PAIR_OVERLAP', severity: 'WARNING', itemIds: [], message: 'Two captured boxes overlap; one of them may be wrong.',
      details: { key: 'a:b', a: 'a', b: 'b', sharePct: 80, nameEnA: 'Plant', nameEnB: 'Cabinet', nameTrA: 'Bitki', nameTrB: 'Dolap' },
    };
    expect(issueText(t, pair)).toBe('editor.issues.CAPTURED_PAIR_OVERLAP|Two captured boxes overlap; one of them may be wrong.');
    expect(issueText(t, { ...pair, details: { ...pair.details!, duplicate: 1 } })).toContain('editor.issues.CAPTURED_PAIR_DUPLICATE|');
    const interpolate = (text: string) => text.replace(/\{\{(\w+)\}\}/g, (_, k: string) => String(pair.details![k]));
    const at = (locale: Record<string, unknown>, key: string) => resolve(locale, `editor.issues.${key}`) as string;
    expect(interpolate(at(en, 'CAPTURED_PAIR_OVERLAP'))).toBe('Two scanned boxes overlap: Plant and Cabinet. One of them may be wrong.');
    expect(interpolate(at(tr, 'CAPTURED_PAIR_OVERLAP'))).toBe('Taramadaki iki kutu iç içe: Bitki ve Dolap. Biri yanlış olabilir.');
  });

  it('localises the kitchen corner gap with its width, and a low window sill apart from a door', () => {
    const corner: PlacementIssue = {
      code: 'CORNER_GAP', severity: 'WARNING', itemIds: ['m'], message: 'There is a gap at this kitchen corner.',
      details: { runId: 'r', gap: 0.05, suggestion: 'shift' },
    };
    expect(issueText(t, corner)).toBe('editor.issues.CORNER_GAP|There is a gap at this kitchen corner.');
    const sill: PlacementIssue = {
      code: 'RUN_OPENING_CONFLICT', severity: 'BLOCK', itemIds: ['m'], message: 'A window sill is lower than the worktop here.',
      details: { runId: 'r', openingId: 'o', kind: 'window', key: 'o:window' },
    };
    expect(issueText(t, sill)).toContain('editor.issues.RUN_OPENING_CONFLICT_WINDOW|');
    expect(issueText(t, { ...sill, details: { ...sill.details, kind: 'door' } })).toContain('editor.issues.RUN_OPENING_CONFLICT|');
  });

  it('tells the per-module built-in limit from the design-wide one (review R2-N1)', () => {
    const limit = (itemIds: string[]): PlacementIssue => ({
      code: 'SLOT_LIMIT', severity: 'BLOCK', itemIds, message: 'limit', details: { count: 5, limit: 4 },
    });
    expect(issueText(t, limit(['host']))).toBe('editor.issues.SLOT_LIMIT|limit');
    expect(issueText(t, limit([]))).toBe('editor.issues.SLOT_LIMIT_DESIGN|limit');
  });
});

describe('blockedSaveReason (GENEL-25)', () => {
  const gone = (id: string) => ({ code: 'UNKNOWN_PRODUCT', severity: 'BLOCK', itemIds: [id], message: 'This product is no longer available.' });
  const names: Record<string, string> = { a: 'Sofa', b: 'Lamp', c: 'Sofa' };
  const say = ((key: string, options?: { names?: string; defaultValue?: string }) => `${key}|${options?.names ?? options?.defaultValue ?? ''}`) as unknown as TFunction;

  it('names every product that was withdrawn before the save, once', () => {
    const details = { issues: ['a', 'b', 'c'].map(gone) };
    expect(blockedSaveReason(say, details, (id) => names[id])).toBe('editor.withdrawnBeforeSave|Sofa, Lamp');
    expect(tr.editor.withdrawnBeforeSave).toContain('{{names}}');
    expect(en.editor.withdrawnBeforeSave).toContain('{{names}}');
  });

  it('keeps the general text when no name is known', () => {
    expect(blockedSaveReason(say, { issues: [gone('x')] }, (id) => names[id])).toBe('editor.issues.UNKNOWN_PRODUCT|This product is no longer available.');
  });
});
