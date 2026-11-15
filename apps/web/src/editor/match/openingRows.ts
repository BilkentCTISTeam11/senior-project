import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import type { EditorProduct } from '../editor.api';
import { DOOR_STYLES, resolveOpeningFinish, resolveOpeningProduct, WINDOW_STYLES } from '../openings';
import type { MatchDesignDecisions, MatchOpening, MatchOpeningCandidate, OpeningStyleSuggestion } from './matchTypes';

/**
 * M9-4 P2 (spec docs/tasks/mobile/M9-4-P2-openings-spec.md section 4): the review sheet's model of the proposal's doors and windows. Pure.
 * An opening finish is a design setting (`scene.openings`), not a placed item: no origin, no quota, never applied without a tap.
 */
export type OpeningRowState = 'open' | 'fitted' | 'applied' | 'kept';

export interface OpeningRow {
  key: string;
  opening: MatchOpening;
  state: OpeningRowState;
  /** The room's opening now, in cm (a pick that resized it changes these; the proposal's numbers are from the run). */
  widthCm: number;
  heightCm: number;
  sillCm: number;
  /** The style the opening is drawn with now (procedural; a fitted product draws itself). */
  currentStyle: string;
  /** The usable product fitted into the opening now, if any. */
  currentProductId: string | null;
  /** The proposal's style, only when it differs from the current one, the opening carries no product and no explicit style, and the style exists for its type. */
  suggestStyle: OpeningStyleSuggestion | null;
  candidates: MatchOpeningCandidate[];
}

const allowed = (type: 'DOOR' | 'WINDOW', style: string): boolean => (type === 'DOOR' ? DOOR_STYLES : WINDOW_STYLES).some((s) => s === style);

/**
 * One row per proposal opening that still exists in the room with the same type, and has something to show: products, a differing style
 * suggestion, or a recorded decision. An opening the user already styled or fitted keeps its look ("Şu an"); a style is never suggested over it.
 */
export function buildOpeningRows(
  openings: readonly MatchOpening[],
  room: Pick<RoomDocument, 'openings'>,
  scene: Pick<SceneDocument, 'openings'>,
  products: Record<string, EditorProduct>,
  decisions?: MatchDesignDecisions,
): OpeningRow[] {
  const rows: OpeningRow[] = [];
  for (const o of openings) {
    const live = room.openings.find((r) => r.id === o.openingId);
    if (!live || live.type !== o.type) continue;
    const current = resolveOpeningFinish(scene, live);
    const fitted = resolveOpeningProduct(scene, live, products);
    const decision = decisions?.entries[o.key]?.state;
    const stored = (scene.openings ?? []).find((f) => f.openingId === live.id);
    // Never over a style the user (or an earlier tap) chose: a suggestion shows only while the opening has no explicit style of its own.
    const suggest = o.finish && !fitted && !stored?.productId && !stored?.style && o.finish.style !== current.style && allowed(o.type, o.finish.style) ? o.finish.style : null;
    // "Applied" is read from the scene too: a decision whose effect the user has since undone (style reset, product removed) does not stay "Uygulandı".
    const appliedStyle = decision === 'accepted' && !!o.finish && stored?.style === o.finish.style;
    const appliedProduct = decision === 'swapped' && !!decisions?.entries[o.key]?.productId && stored?.productId === decisions.entries[o.key]!.productId;
    const state: OpeningRowState = decision === 'kept' ? 'kept' : appliedStyle || appliedProduct ? 'applied' : fitted ? 'fitted' : 'open';
    if (state === 'open' && !suggest && o.candidates.length === 0) continue;
    if (state === 'fitted' && !suggest && o.candidates.length === 0) continue;
    rows.push({ key: o.key, opening: o, widthCm: Math.round(live.width * 100), heightCm: Math.round(live.height * 100), sillCm: Math.round(live.sillHeight * 100), state, currentStyle: current.style, currentProductId: fitted?.product.id ?? null, suggestStyle: suggest, candidates: o.candidates });
  }
  return rows;
}

/** Rows that still need a decision: a style to apply, or products on an opening that has none. */
export const openOpeningRows = (rows: readonly OpeningRow[]): OpeningRow[] =>
  rows.filter((r) => r.state === 'open' && (r.suggestStyle !== null || (r.candidates.length > 0 && r.currentProductId === null)));

/** Rows the bulk "Önerilen biçimleri uygula" may touch: open, a style to apply, and no finish of any kind stored yet. */
export const bulkStyleRows = (rows: readonly OpeningRow[], scene: Pick<SceneDocument, 'openings'>): OpeningRow[] =>
  rows.filter((r) => r.state === 'open' && r.suggestStyle !== null && !(scene.openings ?? []).some((f) => f.openingId === r.opening.openingId));

/** The scene with these styles set (keeps colour and product); one commit's worth. */
export function withOpeningStyles(scene: SceneDocument, styles: readonly { openingId: string; style: OpeningStyleSuggestion }[]): SceneDocument {
  let openings = scene.openings ?? [];
  for (const { openingId, style } of styles) {
    const current = openings.find((f) => f.openingId === openingId);
    openings = [...openings.filter((f) => f.openingId !== openingId), { ...current, openingId, style }];
  }
  return { ...scene, openings };
}
