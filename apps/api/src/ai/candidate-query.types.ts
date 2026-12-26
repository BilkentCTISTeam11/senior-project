import type { RoomDocument } from '@keyif/scene-schema';
import type { AnchorType, RoomType } from '../generated/prisma/client';

/** AI-02: one catalogue slot to fill. All fields are validated by CandidateQueryService before any query. */
export type CandidateSlot = {
  slotId: string;
  /** One exact category slug; descendants follow the GET /products semantics. */
  category: string;
  kind: 'OBJECT' | 'SURFACE';
  surfaceTarget?: 'FLOOR' | 'WALL' | 'CEILING';
  anchorType?: AnchorType;
  roomType?: RoomType;
  style: string[];
  colour: string[];
  material: string[];
  /** TRY base price ceiling; for a SURFACE the price per M2 / LITRE. */
  priceMax: number;
  /** Optional TRY base price floor, same unit as `priceMax` (AI-04 asks for one price window per slot). */
  priceMin?: number;
  /** Metres. */
  maxDims?: { width: number; depth: number; height: number };
};

export type CandidateContext = {
  room: RoomDocument;
  /** Required for a door/window slot. */
  openingId?: string;
  openingKind?: 'DOOR' | 'WINDOW';
  /** Default 10, integer 1..20. */
  limit?: number;
  /** GENEL-29: products already shown. They are left out before the limit counts, so a further query reaches further rows. */
  exclude?: readonly string[];
  /**
   * AI-07 E6d: `FULL` (default) runs the count probes behind `emptyCause` / `hiddenByRoomType` on an empty `NO_MATCH`; `NONE`
   * skips them, for a query whose empty diagnostics the caller never reads (the colour query without roomType).
   */
  diagnostics?: 'FULL' | 'NONE';
  /**
   * AI-07 E6f: `TOLERANCE` (default) keeps only door/window products within `OPENING_PRODUCT_TOLERANCE` of the opening;
   * `ANY_SIZE` replaces that check with the suggestion caps (`withinResizeCaps`; type, room fit, asset and price rules unchanged),
   * reads every page (bounded) and returns the frames nearest to the opening first, for the nearest-size suggestion of an opening
   * slot that came back `NO_FIT`. Never used to fill a slot.
   */
  openingFit?: 'TOLERANCE' | 'ANY_SIZE';
  /**
   * AI-14 follow-up 4: `CHEAPEST` (default) keeps the first `limit` usable products in price order. `SPREAD` reads at most
   * `CANDIDATE_MAX_PAGES` pages of `CANDIDATE_PAGE_SIZE` rows, stratified over the whole listing (`spreadPages`, review S1), and
   * returns `limit` usable products spread over the price range of the whole window (`spreadByPrice`), so dear and mid products
   * are seen too. For the architect-first selection.
   */
  pricing?: 'CHEAPEST' | 'SPREAD';
};

export type CompactCommon = {
  id: string;
  name: string;
  price: number;
  currency: 'TRY';
  style: string[];
  colour: string[];
  material: string[];
  /** `price` is the TOTAL (base + delta), never the delta. */
  variants: { id: string; name: string; price: number }[];
  variantsTruncated: boolean;
};

export type CompactCandidate = CompactCommon &
  (
    | {
        kind: 'OBJECT';
        /** width, depth, height in metres. */
        dimsM: [number, number, number];
        anchorType: AnchorType;
        allowedAnchors: AnchorType[];
        assetVersion: number;
        opening?: { type: 'DOOR' | 'WINDOW'; frameSizeM: [number, number] };
      }
    | {
        kind: 'SURFACE';
        target: 'FLOOR' | 'WALL' | 'CEILING';
        priceUnit: 'M2' | 'LITRE';
        coverageM2PerLitre: number | null;
        coats: number;
        repeatM: [number, number];
        paintHex: string | null;
      }
  );

export type CandidateResult = {
  slotId: string;
  candidates: CompactCandidate[];
  /** List rows examined (at most 300). */
  scanned: number;
  /** Unexamined list results remain; a bounded search, not a claim that the catalogue has no more. */
  truncated: boolean;
  emptyReason?: 'NO_MATCH' | 'NO_USABLE_ASSET' | 'NO_FIT';
  /**
   * Set with `emptyReason: 'NO_MATCH'` only. `CATEGORY_EMPTY`: no eligible product in the category at any price (the other
   * filters still apply); `PRICE_WINDOW`: such products exist but the slot's price window excluded them.
   */
  emptyCause?: 'CATEGORY_EMPTY' | 'PRICE_WINDOW';
  /**
   * Set only with `emptyCause: 'CATEGORY_EMPTY'` on a slot that carried a roomType: the category has eligible-looking products at
   * some price once the roomType filter is dropped (its `room_types` do not list the slot's), so it is not truly empty. Diagnostics
   * only; `candidatesFor` still returns nothing and the caller decides whether to retry without the roomType.
   */
  hiddenByRoomType?: true;
};

export type PinnedRejectReason = 'NOT_AVAILABLE' | 'UNSUPPORTED_KIND' | 'NO_USABLE_ASSET' | 'NO_FIT';

/** Result of `CandidateQueryService.pinnedFor` for one user-chosen product id. */
export type PinnedResult =
  | { id: string; candidate: CompactCandidate; categorySlug: string }
  | { id: string; reject: PinnedRejectReason };
