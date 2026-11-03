import { reanchorStructures, signedArea, validateStructures, wallsOf } from '@keyif/scene-engine';
import type { RoomOpening, RoomStructure, Vec2 } from '@keyif/scene-schema';
import { formatLength } from './configurator';
import type { AiDraftNotice, AiRoomDraftResponse, DraftOpening } from './rooms.api';

type T = (key: string, options?: Record<string, unknown>) => string;
export type ConfiguratorMode = 'quick' | 'freeform';

/**
 * Ids of openings that came from an AI draft (`ai-open-<draft>-<n>`); the configurator treats them more carefully.
 * The draft number keeps ids unique across drafts, so editor fields that read their value on mount never show the
 * numbers of an earlier draft's opening in the same slot.
 */
export const AI_OPENING_PREFIX = 'ai-open-';
export const aiOpeningId = (index: number, draft = 1) => `${AI_OPENING_PREFIX}${draft}-${index + 1}`;
export const isAiOpening = (opening: RoomOpening) => opening.id.startsWith(AI_OPENING_PREFIX);

/**
 * After one polygon edge was resized: AI openings that still fit their wall stay, everything else is cleared
 * as before (non-AI openings keep the existing "reset on geometry edit" behaviour).
 */
export function keepFittingAiOpenings(openings: RoomOpening[], walls: { index: number; length: number }[]): RoomOpening[] {
  return openings.filter((opening) => {
    if (!isAiOpening(opening)) return false;
    const wall = walls[opening.wallIndex];
    return !!wall && opening.offset + opening.width <= wall.length + 1e-6;
  });
}

/**
 * Openings after an edge resize produced `next` (before it is made counter-clockwise). When the resize flipped
 * the polygon, `ensureCounterClockwise` reverses it and every wall number changes, so nothing is kept.
 */
export function openingsAfterResize(openings: RoomOpening[], next: Vec2[]): RoomOpening[] {
  return signedArea(next) > 0 ? keepFittingAiOpenings(openings, wallsOf(next)) : [];
}

export const AI_TEXT_MAX = 2000;
export const AI_TEXT_MIN = 3;

/** Errors a second attempt can plausibly fix (another request running, throttle, provider hiccup, timeout, network). */
const RETRYABLE = new Set([
  'AI_BUSY',
  'AI_RATE_LIMITED',
  'RATE_LIMITED',
  'AI_UNAVAILABLE',
  'AI_TIMEOUT',
  'AI_OUTPUT_FAILED',
  'AI_ABORTED',
  'NETWORK_ERROR',
]);

export interface AiDraftErrorView {
  text: string;
  retryable: boolean;
  /** Plain reasons for `ROOM_DRAFT_INVALID`, only the codes the app has a sentence for. */
  reasons: string[];
}

interface ApiErrorLike { statusCode: number; code: string; details?: unknown }
const isApiErrorLike = (error: unknown): error is ApiErrorLike =>
  !!error && typeof error === 'object' && typeof (error as ApiErrorLike).code === 'string' && typeof (error as ApiErrorLike).statusCode === 'number';

/**
 * A failed draft request in the interface language: `rooms.ai.errors.<CODE>`, else `rooms.ai.errors.generic`.
 * The server's English `message` is never shown.
 */
export function aiDraftError(t: T, error: unknown): AiDraftErrorView {
  if (!isApiErrorLike(error)) return { text: t('rooms.ai.errors.generic'), retryable: true, reasons: [] };
  const text = t(`rooms.ai.errors.${error.code}`, { min: AI_TEXT_MIN, max: AI_TEXT_MAX, defaultValue: '' }) || t('rooms.ai.errors.generic');
  const reasons: string[] = [];
  if (error.code === 'ROOM_DRAFT_INVALID' && Array.isArray(error.details)) {
    for (const detail of error.details as { code?: unknown; params?: Record<string, number | string> }[]) {
      if (typeof detail?.code !== 'string') continue;
      const reason = t(`rooms.ai.invalid.${detail.code}`, { ...(detail.params ?? {}), defaultValue: '' });
      if (reason && !reasons.includes(reason)) reasons.push(reason);
    }
  }
  return { text, retryable: RETRYABLE.has(error.code) || error.statusCode === 504 || error.statusCode === 0, reasons };
}

const NUMBER_FORMAT_KEYS_RAW = new Set(['count']);

/** Turns the machine words and numbers of a notice into display values (enum names, wall numbers, decimals). */
function localizeParams(t: T, language: string, params: AiDraftNotice['params']): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(params ?? {})) {
    if (typeof value === 'number') {
      if (key === 'wall') out[key] = t('configurator.wallNumber', { number: value + 1 });
      else if (NUMBER_FORMAT_KEYS_RAW.has(key)) out[key] = value;
      else out[key] = value.toLocaleString(language, { maximumFractionDigits: 2 });
      continue;
    }
    const lookup: Record<string, string> = {
      type: `configurator.${value}`,
      kind: `rooms.ai.structureKinds.${value}`,
      compass: `rooms.ai.compass.${value}`,
      wall: `rooms.ai.compass.${value}`,
      field: `rooms.ai.fields.${value}`,
      reason: `rooms.ai.reasons.${value}`,
    };
    const translated = lookup[key] ? t(lookup[key], { defaultValue: '' }) : '';
    out[key] = translated || value;
  }
  return out;
}

/** One assumption/warning as a sentence; an unknown code gives `''` so the caller can skip or generalise it. */
export function describeNotice(t: T, language: string, group: 'assumptions' | 'warnings', notice: AiDraftNotice): string {
  return t(`rooms.ai.${group}.${notice.code}`, { ...localizeParams(t, language, notice.params), defaultValue: '' });
}

export interface DraftStructures {
  /** The structures exactly as the draft returned them, in the polygon `polygon`. */
  items: RoomStructure[];
  polygon: Vec2[];
  /** The configurator mode the draft filled; structures only apply while that mode is active. */
  mode: ConfiguratorMode;
}

const samePolygon = (a: readonly Vec2[], b: readonly Vec2[]) =>
  a.length === b.length && a.every((p, i) => p[0] === b[i]![0] && p[1] === b[i]![1]);

/**
 * The draft's structures against the room as it is now: carried along (`reanchorStructures`) and checked again
 * (`validateStructures`). A structure that no longer fits is left out and counted in `dropped`; `hidden` counts
 * structures not applied because the mode changed or the room is not closed. Always derived from the untouched draft.
 * `carriedFromQuick` (AI-13d): the freeform plan descends from the quick rectangle, so a quick draft's structures
 * apply in freeform too (and a freeform draft's do not).
 */
export function currentStructures(
  base: DraftStructures | null,
  mode: ConfiguratorMode,
  polygon: Vec2[] | null,
  openings: RoomOpening[],
  carriedFromQuick = false,
): { items: RoomStructure[]; dropped: number; hidden: number } {
  if (!base || base.items.length === 0) return { items: [], dropped: 0, hidden: 0 };
  // A carried plan is the quick rectangle: only a quick draft's structures belong on it, never a POLYGON draft's.
  const applies = carriedFromQuick && mode === 'freeform' ? base.mode === 'quick' : base.mode === mode;
  if (!applies || !polygon || polygon.length < 3) return { items: [], dropped: 0, hidden: base.items.length };
  const moved = samePolygon(base.polygon, polygon) ? base.items : reanchorStructures(base.items, base.polygon, polygon);
  const issues = validateStructures({ floorPolygon: polygon, openings, structures: moved });
  if (issues.length === 0) return { items: moved, dropped: 0, hidden: 0 };
  const everything = issues.some((issue) => !issue.structureId);
  const bad = new Set(issues.map((issue) => issue.structureId));
  const items = everything ? [] : moved.filter((structure) => !bad.has(structure.id));
  return { items, dropped: moved.length - items.length, hidden: 0 };
}

export interface DraftForm {
  mode: ConfiguratorMode;
  name: string;
  ceilingText: string;
  /** Quick mode only. */
  widthText?: string;
  depthText?: string;
  /** Freeform only: the closed, counter-clockwise polygon. */
  points?: Vec2[];
  openings: RoomOpening[];
  structures: DraftStructures;
}

const flipSwing = (swing: RoomOpening['swing']): RoomOpening['swing'] =>
  swing.endsWith('LEFT') ? swing.replace(/LEFT$/, 'RIGHT') as RoomOpening['swing']
    : swing.endsWith('RIGHT') ? swing.replace(/RIGHT$/, 'LEFT') as RoomOpening['swing'] : swing;

/**
 * The server already returns counter-clockwise polygons; if one ever arrives clockwise it is reversed and the
 * openings are moved to the same physical walls (wall i → n-2-i, offset measured from the other end, hinge mirrored).
 */
function counterClockwise(points: Vec2[], openings: RoomOpening[]): { points: Vec2[]; openings: RoomOpening[] } {
  if (signedArea(points) > 0) return { points, openings };
  const reversed = [...points].reverse();
  const n = points.length;
  const walls = wallsOf(points);
  return {
    points: reversed,
    openings: openings.map((opening) => {
      const length = walls[opening.wallIndex]?.length ?? 0;
      return { ...opening, wallIndex: (n - 2 - opening.wallIndex + 2 * n) % n, offset: Math.max(0, length - opening.offset - opening.width), swing: flipSwing(opening.swing) };
    }),
  };
}

/** The configurator state for a draft response. Nothing is saved: the user edits and presses the normal save. */
export function draftToForm({ draft }: Pick<AiRoomDraftResponse, 'draft'>, locale: string, serial = 1): DraftForm {
  const body = draft.body;
  const openings: RoomOpening[] = body.openings.map((opening: DraftOpening, index) => ({ ...opening, sillHeight: opening.sillHeight ?? 0, id: aiOpeningId(index, serial) }));
  const common = { name: body.name, ceilingText: formatLength(body.ceilingHeight, locale) };
  if (draft.kind === 'RECT') {
    const { width, depth } = draft.body;
    return {
      ...common, mode: 'quick', widthText: formatLength(width, locale), depthText: formatLength(depth, locale), openings,
      structures: { items: body.structures ?? [], mode: 'quick', polygon: [[0, 0], [width, 0], [width, depth], [0, depth]] },
    };
  }
  const ccw = counterClockwise(draft.body.floorPolygon.map(([x, z]) => [x, z] as Vec2), openings);
  return {
    ...common, mode: 'freeform', points: ccw.points, openings: ccw.openings,
    structures: { items: body.structures ?? [], mode: 'freeform', polygon: ccw.points },
  };
}
