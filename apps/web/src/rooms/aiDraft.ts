import { reanchorStructures, validateStructures } from '@keyif/scene-engine';
import { type RoomOpening, type RoomStructure, type Vec2 } from '@keyif/scene-schema';
import { isApiError } from '../api/client';
import { toErrorText } from '../lib/errorText';
import { type AiDraftNotice } from './rooms.api';

type T = (key: string, options?: Record<string, unknown>) => string;

/** Ids of openings that came from an AI draft (`ai-open-<n>`); the configurator treats them more carefully. */
export const AI_OPENING_PREFIX = 'ai-open-';
export const aiOpeningId = (index: number) => `${AI_OPENING_PREFIX}${index + 1}`;
export const isAiOpening = (opening: RoomOpening) => opening.id.startsWith(AI_OPENING_PREFIX);

/**
 * After one polygon edge was resized: AI openings that still fit their wall stay, everything else is cleared
 * as before (non-AI openings keep the existing "reset on geometry edit" behaviour). Walls that did not move
 * are untouched, so only the two walls next to the moved corner need the length check.
 */
export function keepFittingAiOpenings(openings: RoomOpening[], walls: { index: number; length: number }[]): RoomOpening[] {
  return openings.filter((opening) => {
    if (!isAiOpening(opening)) return false;
    const wall = walls[opening.wallIndex];
    return !!wall && opening.offset + opening.width <= wall.length + 1e-6;
  });
}

export const AI_TEXT_MAX = 2000;
export const AI_TEXT_MIN = 3;

/** Errors a second attempt can plausibly fix (another request running, throttle, provider hiccup, timeout). */
const RETRYABLE = new Set([
  'AI_BUSY',
  'AI_RATE_LIMITED',
  'RATE_LIMITED',
  'AI_UNAVAILABLE',
  'AI_TIMEOUT',
  'AI_OUTPUT_FAILED',
  'AI_ABORTED',
]);

export interface AiDraftErrorView {
  text: string;
  retryable: boolean;
  /** Plain reasons for `ROOM_DRAFT_INVALID`, only the codes the web has a sentence for. */
  reasons: string[];
}

/**
 * A failed draft request in the interface language. The body is the shared AI error
 * `{ statusCode, code, message, details? }`; the server's English `message` is never shown.
 * Texts come from `rooms.ai.errors.<CODE>`, then the shared `apiErrors`, then the status.
 */
export function aiDraftError(t: T, error: unknown): AiDraftErrorView {
  // `rooms.ai.errors.VALIDATION_FAILED` names the length bounds; pass them so the copy never drifts from the limits.
  const text = toErrorText((key, options) => t(key, { min: AI_TEXT_MIN, max: AI_TEXT_MAX, ...options }), error, 'rooms.ai');
  if (!isApiError(error)) return { text, retryable: true, reasons: [] };
  const reasons: string[] = [];
  if (error.code === 'ROOM_DRAFT_INVALID' && Array.isArray(error.details)) {
    for (const detail of error.details as { code?: unknown; params?: Record<string, number | string> }[]) {
      if (typeof detail?.code !== 'string') continue;
      const reason = t(`rooms.ai.invalid.${detail.code}`, { ...(detail.params ?? {}), defaultValue: '' });
      if (reason && !reasons.includes(reason)) reasons.push(reason);
    }
  }
  return { text, retryable: RETRYABLE.has(error.code) || error.statusCode === 504, reasons };
}

const NUMBER_FORMAT_KEYS_RAW = new Set(['count']);

/** Turns the machine words and numbers of a notice into display values (enum names, wall numbers, decimals). */
function localizeParams(t: T, language: string, params: AiDraftNotice['params']): Record<string, string | number> {
  const out: Record<string, string | number> = {};
  for (const [key, value] of Object.entries(params ?? {})) {
    if (typeof value === 'number') {
      if (key === 'wall') out[key] = t('rooms.openings.wallNumber', { number: value + 1 });
      else if (NUMBER_FORMAT_KEYS_RAW.has(key)) out[key] = value;
      else out[key] = value.toLocaleString(language, { maximumFractionDigits: 2 });
      continue;
    }
    const lookup: Record<string, string> = {
      type: `rooms.openings.${value}`,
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
export function describeNotice(
  t: T,
  language: string,
  group: 'assumptions' | 'warnings',
  notice: AiDraftNotice,
): string {
  return t(`rooms.ai.${group}.${notice.code}`, {
    ...localizeParams(t, language, notice.params),
    defaultValue: '',
  });
}

export interface DraftStructures {
  /** The structures exactly as the draft returned them, in the polygon `polygon`. */
  items: RoomStructure[];
  polygon: Vec2[];
  /** The configurator mode the draft filled; structures only apply while that mode is active. */
  mode: 'quick' | 'freeform';
}

const samePolygon = (a: readonly Vec2[], b: readonly Vec2[]) =>
  a.length === b.length && a.every((p, i) => p[0] === b[i]![0] && p[1] === b[i]![1]);

/**
 * The draft's structures against the room as it is now. The configurator cannot edit them, so when the user
 * changes the geometry they are carried along (`reanchorStructures`) and checked again (`validateStructures`);
 * a structure that no longer fits (outside the room, blocking an opening or a door swing) is left out and
 * counted in `dropped`; `hidden` counts structures not applied because the mode or room shape changed. Always derived from the untouched draft, so a half-typed width does not lose them for good.
 */
export function currentStructures(
  base: DraftStructures | null,
  mode: 'quick' | 'freeform',
  polygon: Vec2[] | null,
  openings: RoomOpening[],
): { items: RoomStructure[]; dropped: number; hidden: number } {
  if (!base || base.items.length === 0) return { items: [], dropped: 0, hidden: 0 };
  // Not silent: the draft's structures only apply in the mode it filled and on a closed room. Elsewhere they are
  // kept (switching back restores them) but not saved, and the card says so via `hidden`.
  if (base.mode !== mode || !polygon || polygon.length < 3) {
    return { items: [], dropped: 0, hidden: base.items.length };
  }
  const moved = samePolygon(base.polygon, polygon)
    ? base.items
    : reanchorStructures(base.items, base.polygon, polygon);
  const issues = validateStructures({ floorPolygon: polygon, openings, structures: moved });
  if (issues.length === 0) return { items: moved, dropped: 0, hidden: 0 };
  const everything = issues.some((issue) => !issue.structureId);
  const bad = new Set(issues.map((issue) => issue.structureId));
  const items = everything ? [] : moved.filter((structure) => !bad.has(structure.id));
  return { items, dropped: moved.length - items.length, hidden: 0 };
}
