import { effectiveFit, wallsOf, WALL_THICKNESS, type OpeningFitContext, type OpeningFitSpec } from '@keyif/scene-engine';
import { effectiveOpeningKind, type OpeningKind, type RoomDocument, type RoomOpening } from '@keyif/scene-schema';

/**
 * M9-4 P2 (spec docs/tasks/mobile/M9-4-P2-openings-spec.md): what the matcher proposes for the room's doors and windows. Pure: it reads the room
 * document and the catalogue's door/window products and writes nothing. It never changes an opening; the editor applies a card on the user's tap.
 */

/**
 * A product within 5 cm that is not exactly the scanned size resizes the opening when the user picks it (the existing atomic pick, spec rule 1).
 * False: only products whose pick changes nothing in the room (no patch) are offered; scanned doors have swing NONE, so then no hinged door is offered.
 */
export const OPENINGS_ALLOW_ROOM_EDIT = true;
/** A window narrower than this (compared in whole centimetres: scanned widths are floats) is a single leaf (parent spec 4, `finishes.ts` of main). */
export const WINDOW_DOUBLE_MIN_WIDTH = 1.2;
export const MAX_OPENING_PROPOSALS = 64;
export const MAX_OPENING_CANDIDATES = 3;
/** The whole proposal (objects and openings) must stay under the run's limit (`PROPOSAL_JS_MAX_BYTES` 235 000); openings are dropped first. */
export const OPENINGS_PROPOSAL_MAX_BYTES = 225_000;
const ONE_MM = 1e-3;

export interface OpeningProduct {
  productId: string;
  /** The product's outer (frame-inclusive) size in metres, as the editor's picker fits it. */
  width: number;
  height: number;
  spec: OpeningFitSpec;
}

export type OpeningFitKind = 'EXACT' | 'FIT';
/** What picking the product changes on the room's opening (the `effectiveFit` patch); empty = nothing. */
export type OpeningRoomEdit = 'SIZE' | 'SILL' | 'OFFSET' | 'SWING';

export interface OpeningCandidate {
  productId: string;
  fit: OpeningFitKind;
  /** Product hole minus opening, in cm (one decimal). */
  dWidthCm: number;
  dHeightCm: number;
  operation: OpeningFitSpec['operation'];
  edits: OpeningRoomEdit[];
}

export interface OpeningFinishProposal { style: 'SINGLE' | 'DOUBLE' | 'GLAZED'; reasonCode: string; reasonTr: string }

export interface OpeningProposal {
  /** The decision id: `o-` + the opening id. */
  key: string;
  openingId: string;
  type: 'DOOR' | 'WINDOW';
  kind: OpeningKind;
  wallIndex: number;
  widthCm: number;
  heightCm: number;
  sillCm: number;
  finish?: OpeningFinishProposal;
  candidates: OpeningCandidate[];
  reasonCode: string;
  reasonTr: string;
}

const DECISION_ID = /^[\w-]{1,64}$/;
const cm = (m: number) => Math.round(m * 100);
const cm1 = (m: number) => Math.round(m * 1000) / 10;
const HINGED = new Set<string>(['SINGLE_LEAF', 'DOUBLE_LEAF']);

/** `0` ranks first. A door is hinged or sliding as its kind says; a folding glazing has no product; a window's fixed panes rank last (first for fixed glazing). */
function operationRank(type: 'DOOR' | 'WINDOW', kind: OpeningKind, operation: string): number | null {
  if (kind === 'FOLDING_GLAZING') return null;
  if (type === 'DOOR') {
    if (kind === 'SLIDING_DOOR') return operation === 'SLIDING' ? 0 : null;
    return HINGED.has(operation) ? 0 : null;
  }
  if (kind === 'FIXED_GLAZING') return operation === 'FIXED' ? 0 : 1;
  return operation === 'FIXED' ? 1 : 0;
}

export function finishFor(opening: Pick<RoomOpening, 'type' | 'width'>, kind: OpeningKind): OpeningFinishProposal | undefined {
  if (opening.type === 'WINDOW') {
    if (kind === 'FIXED_GLAZING') return { style: 'SINGLE', reasonCode: 'FIXED_PANE', reasonTr: 'Sabit cam: tek kanatlı pencere' };
    return cm(opening.width) < cm(WINDOW_DOUBLE_MIN_WIDTH)
      ? { style: 'SINGLE', reasonCode: 'WINDOW_NARROW', reasonTr: 'Dar pencere: tek kanatlı' }
      : { style: 'DOUBLE', reasonCode: 'WINDOW_WIDE', reasonTr: 'Geniş pencere: çift kanatlı' };
  }
  if (opening.type === 'DOOR' && kind === 'FOLDING_GLAZING') return { style: 'GLAZED', reasonCode: 'FOLDING_GLAZED', reasonTr: 'Katlanır cam kapı: camlı kapı biçimi' };
  return undefined;
}

function editsOf(patch: { width: number; height: number; sillHeight: number; offset: number; swing?: string } | null, opening: Pick<RoomOpening, 'width' | 'height' | 'sillHeight' | 'offset'>): OpeningRoomEdit[] {
  if (!patch) return [];
  const edits: OpeningRoomEdit[] = [];
  if (Math.abs(patch.width - opening.width) > ONE_MM || Math.abs(patch.height - opening.height) > ONE_MM) edits.push('SIZE');
  if (Math.abs(patch.sillHeight - opening.sillHeight) > ONE_MM) edits.push('SILL');
  if (Math.abs(patch.offset - opening.offset) > ONE_MM) edits.push('OFFSET');
  if (patch.swing) edits.push('SWING');
  return edits;
}

/**
 * One proposal per DOOR and WINDOW of the room (passages are not proposed). The glass question (owner Q5a) is not here until G1 gives it a home. `taken` are the captured object ids: an opening whose decision key
 * equals one is skipped, as is one whose key is not a valid decision id. Every such opening is listed; the editor shows the ones with something to say.
 */
export function openingProposals(
  room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight' | 'openings'>,
  products: readonly OpeningProduct[],
  taken: ReadonlySet<string> = new Set(),
): { items: OpeningProposal[]; skipped: number } {
  const walls = wallsOf(room.floorPolygon);
  const items: OpeningProposal[] = [];
  const seen = new Set<string>();
  let skipped = 0;
  for (const opening of room.openings) {
    if (opening.type !== 'DOOR' && opening.type !== 'WINDOW') continue;
    const key = `o-${opening.id}`;
    const wall = walls[opening.wallIndex];
    if (!DECISION_ID.test(key) || taken.has(key) || seen.has(key) || !wall || !Number.isFinite(wall.length) || items.length >= MAX_OPENING_PROPOSALS) { skipped++; continue; }
    seen.add(key);
    const type = opening.type;
    const kind = effectiveOpeningKind(opening);
    const context: OpeningFitContext = {
      wallLength: wall.length,
      ceilingHeight: room.ceilingHeight,
      siblings: room.openings.filter((o) => o.id !== opening.id && o.wallIndex === opening.wallIndex),
      wallDepth: WALL_THICKNESS,
    };
    const ranked: { c: OpeningCandidate; op: number; err: number }[] = [];
    if (opening.captureConfidence !== 'low') {
      for (const p of products) {
        if (p.spec.openingType !== type) continue;
        const op = operationRank(type, kind, p.spec.operation);
        if (op === null) continue;
        const fit = effectiveFit(p.spec, { width: p.width, height: p.height }, opening, context);
        if ((fit.state !== 'EXACT' && fit.state !== 'FIT') || fit.blocked) continue;
        const edits = editsOf(fit.patch, opening);
        if (!OPENINGS_ALLOW_ROOM_EDIT && fit.patch !== null) continue;
        ranked.push({
          c: { productId: p.productId, fit: fit.state, dWidthCm: cm1(fit.dWidth), dHeightCm: cm1(fit.dHeight), operation: p.spec.operation, edits },
          op,
          err: Math.abs(fit.dWidth) + Math.abs(fit.dHeight),
        });
      }
    }
    ranked.sort((a, b) => a.op - b.op || (a.c.fit === b.c.fit ? 0 : a.c.fit === 'EXACT' ? -1 : 1) || a.err - b.err || (a.c.productId < b.c.productId ? -1 : a.c.productId > b.c.productId ? 1 : 0));
    const candidates = ranked.slice(0, MAX_OPENING_CANDIDATES).map((r) => r.c);
    const finish = finishFor(opening, kind);
    const exact = candidates.filter((c) => c.fit === 'EXACT').length;
    let reasonCode: string;
    let reasonTr: string;
    if (candidates.length > 0) {
      reasonCode = exact > 0 ? 'EXACT_PRODUCT' : 'FIT_PRODUCT';
      reasonTr = exact > 0 ? `Ölçüsü birebir uyan ${exact} ürün var` : 'Ölçüsü yaklaşık (en fazla 5 cm fark) uyan ürün var';
    } else if (opening.captureConfidence === 'low') { reasonCode = 'LOW_CONFIDENCE'; reasonTr = 'Ölçü güveni düşük: ürün önerilmedi'; }
    else if (kind === 'FOLDING_GLAZING') { reasonCode = 'FOLDING_NO_PRODUCT'; reasonTr = 'Katlanır cam için katalogda ürün yok: tarama ölçüsüyle çiziliyor'; }
    else { reasonCode = 'NO_PRODUCT'; reasonTr = 'Katalogda bu ölçüye uyan ürün yok: tarama ölçüsüyle çiziliyor'; }
    items.push({
      key, openingId: opening.id, type, kind, wallIndex: opening.wallIndex,
      widthCm: cm(opening.width), heightCm: cm(opening.height), sillCm: cm(opening.sillHeight),
      ...(finish ? { finish } : {}), candidates,
      reasonCode, reasonTr,
    });
  }
  return { items, skipped };
}
