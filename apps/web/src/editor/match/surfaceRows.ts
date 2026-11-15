import type { MatchDesignDecisions, MatchSurfaceCandidate, MatchSurfaceItem, SurfaceReasonCode } from './matchTypes';

/**
 * M9-4 P3 (spec docs/tasks/mobile/M9-4-P3-surface-lights-spec.md section 5): the review sheet's model of the proposal's small items on tables and
 * shelves ("Masa/raf üstü"). Pure: the tray's keys and the placed keys are passed in (the latter live in `localStorage`). A guest here is the
 * user's own placement (origin MANUAL, no scanned object replaced): the sheet only ever fills the tray ("Yerleştirilecekler") and never places.
 */
export type SurfaceItemState = 'open' | 'chipped' | 'placed' | 'kept';
/** Where the item rested, by the carrier's RoomPlan category (the sheet words it "kanepenin üstünde"); `unknown` = no carrier link ("yeri belirsiz"). */
export type SurfaceWhere = 'sofa' | 'bed' | 'chair' | 'table' | 'storage' | 'other' | 'unknown';
const KNOWN: readonly string[] = ['sofa', 'bed', 'chair', 'table', 'storage'];

export interface SurfaceItemLine {
  item: MatchSurfaceItem;
  state: SurfaceItemState;
  where: SurfaceWhere;
}

/** `open`: at least one item still to decide; `added`: nothing open (chipped, placed or decided, some not kept); `kept`: every item is "Gerek yok". */
export type SurfaceRowState = 'open' | 'added' | 'kept';

export interface SurfaceRow {
  key: string;
  cls: string;
  captureKey: string;
  items: SurfaceItemLine[];
  openItems: MatchSurfaceItem[];
  keptItems: MatchSurfaceItem[];
  state: SurfaceRowState;
  /** Up to 3 candidates of the first open item that has any (else the first item that has any): the cards the user chooses from. */
  showcase: MatchSurfaceCandidate[];
  reasonCode: SurfaceReasonCode;
  /** An open item has a candidate product, so "Yerleştirilecekler'e ekle" has something to add. */
  addable: boolean;
}

export interface SurfaceContext {
  decisions?: MatchDesignDecisions | undefined;
  /** The keys of the keyed chips in the tray now. */
  trayKeys: ReadonlySet<string>;
  /** Whether a keyed chip of this design was already placed (`keyPlaced`). */
  isPlaced: (key: string) => boolean;
}

export function whereOf(item: MatchSurfaceItem): SurfaceWhere {
  if (!item.carrier) return 'unknown';
  return KNOWN.includes(item.carrier.carrierCategory) ? (item.carrier.carrierCategory as SurfaceWhere) : 'other';
}

function itemState(item: MatchSurfaceItem, ctx: SurfaceContext): SurfaceItemState {
  const decision = ctx.decisions?.entries[item.key]?.state;
  if (decision === 'kept') return 'kept';
  if (decision === 'accepted' || decision === 'swapped' || ctx.isPlaced(item.key)) return 'placed';
  if (ctx.trayKeys.has(item.key)) return 'chipped';
  return 'open';
}

/** One row per lane class, in the order the proposal lists them; items that are decided, chipped or placed are not open. */
export function buildSurfaceRows(items: readonly MatchSurfaceItem[], ctx: SurfaceContext): SurfaceRow[] {
  const byClass = new Map<string, SurfaceItemLine[]>();
  for (const item of items) {
    const list = byClass.get(item.cls) ?? [];
    list.push({ item, state: itemState(item, ctx), where: whereOf(item) });
    byClass.set(item.cls, list);
  }
  const rows: SurfaceRow[] = [];
  for (const [cls, lines] of byClass) {
    const openItems = lines.filter((l) => l.state === 'open').map((l) => l.item);
    const keptItems = lines.filter((l) => l.state === 'kept').map((l) => l.item);
    const lead = openItems.find((i) => i.candidates.length > 0) ?? lines.map((l) => l.item).find((i) => i.candidates.length > 0);
    const showcase = lead ? lead.candidates.slice(0, 3) : [];
    rows.push({
      key: `surface-${cls}`,
      cls,
      captureKey: lines[0]!.item.captureKey,
      items: lines,
      openItems,
      keptItems,
      state: openItems.length > 0 ? 'open' : keptItems.length === lines.length ? 'kept' : 'added',
      showcase,
      reasonCode: showcase.length > 0 ? 'SIZE_ONLY' : 'NO_PRODUCT',
      addable: openItems.some((i) => i.candidates.length > 0),
    });
  }
  return rows;
}

/** Rows that still ask for something (the banner's count): open and with a product to add. A row with no product is information, not work. */
export const openSurfaceRows = (rows: readonly SurfaceRow[]): SurfaceRow[] => rows.filter((r) => r.state === 'open' && r.addable);

/** The product a chip of this item gets: the user's pick when it is one of the item's own candidates, else the item's best candidate; null without candidates. */
export function chipProductFor(item: MatchSurfaceItem, chosen: string | undefined): string | null {
  if (chosen && item.candidates.some((c) => c.productId === chosen)) return chosen;
  return item.candidates[0]?.productId ?? null;
}
