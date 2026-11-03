import { type SceneDocument } from '@keyif/scene-schema';

/** AI-06 shared contract (mirrors `docs/tasks/ai/AI-06-editor-panel.md` "Shared contract"). */
export type AiMode = 'FULL_ROOM' | 'PLACE_ONLY' | 'PICK_ONLY';
export type AiLayer =
  | 'FLOOR'
  | 'WALL'
  | 'CEILING'
  | 'DOOR'
  | 'WINDOW'
  | 'LIGHTING'
  | 'APPLIANCE'
  | 'TEXTILE'
  | 'FURNITURE';
export type AiRationaleReason =
  | 'STYLE_MATCH'
  | 'COLOUR_MATCH'
  | 'SIZE_FIT'
  | 'PRICE_FIT'
  | 'MATERIAL'
  | 'COMPLEMENTS'
  | 'OTHER';

/** Which finish a `FINISH` slot drives. Absent on a receipt stored before the server added it. */
export interface AiSlotTarget {
  surfaceTarget?: 'FLOOR' | 'WALL' | 'CEILING';
  /** Set for an accent-wall slot; absent for the default wall. */
  accentWallIndex?: number;
  /** Set for DOOR / WINDOW slots. */
  openingId?: string;
}

export interface AiSlot {
  slotId: string;
  layer: AiLayer;
  category: string;
  status: 'PLACED' | 'PICKED' | 'FINISH' | 'UNPLACED';
  productId: string | null;
  variantId: string | null;
  itemIds: string[];
  /** `null` when the product has no price (shown as "fiyat yok", left out of the totals). */
  unitPrice: number | null;
  rationale: { reason: AiRationaleReason; note: string | null } | null;
  target?: AiSlotTarget;
  /** AI-07 E6d: the user's surface colour wish and whether the chosen product meets it. Absent without a wish or on older receipts. */
  wish?: { colours: string[]; matched: boolean };
}

export interface AiUnplaced {
  slotId: string;
  itemId: string | null;
  category: string;
  reason: string;
  /**
   * `CATEGORY_EMPTY` (nothing in the category at all), `PRICE_WINDOW` (products exist, none in the price window) or `ROOM_TYPE`
   * (products exist, none for this room type). A string: unknown values render without a cause text.
   */
  cause?: string;
  issueCodes: string[];
}

/** AI-07 E6f: an opening's size and left edge along its wall (metres). */
export interface AiOpeningSpan {
  width: number;
  height: number;
  offset: number;
}

/**
 * AI-07 E6f: the nearest-size door/window product for an opening no product fits. Not part of the scene or the totals; joined to
 * the `NO_FIT` unplaced row by `slotId`. The opening changes only when the user approves it after "Uygula" (a room PATCH).
 */
export interface AiOpeningResize {
  slotId: string;
  openingId: string;
  openingKind: 'DOOR' | 'WINDOW';
  productId: string;
  /** Always null: the suggestion is the base product at its base price. */
  variantId: null;
  unitPrice: number;
  from: AiOpeningSpan;
  to: AiOpeningSpan;
}

export interface AiProposal {
  proposalId: string;
  replayed: boolean;
  designId: string;
  baseVersion: number;
  mode: AiMode;
  summary: { roomType: string | null; style: string[]; title: string };
  scene: SceneDocument;
  aiItemIds: string[];
  /** AI-14 F8 (D1): `null` when the request carried no price range (no budget bar, no downgrades). */
  band: {
    min: number;
    max: number;
    proposalTotal: number;
    belowMin: boolean;
    downgrades: { slotId: string; fromProductId: string; toProductId: string; savedTry: number }[];
  } | null;
  /** AI-16 E (S5): what the proposal adds in TRY (finishes priced by area), also without a band; absent on older receipts. */
  addedTotalTry?: number;
  slots: AiSlot[];
  unplaced: AiUnplaced[];
  warnings: { code: string; itemIds: string[] }[];
  unlitFixtureItemIds: string[];
  /** AI-07 E6e: wishes the catalogue cannot express. Server-sanitised display text; always rendered as plain text. */
  unmet?: string[];
  /** AI-07 E6f: nearest-size opening suggestions; absent on older receipts. */
  openingResizes?: AiOpeningResize[];
  /** AI-15: up to 4 short designer notes (server-sanitised model text, plain text only); absent when there are none. */
  notes?: AiDesignerNote[];
  allowance: { remaining: number };
}

/** AI-15: the designer-note kinds the panel labels; anything else is dropped by the response guard. */
export const AI_NOTE_KINDS = ['COLOR_LIGHT', 'LAYOUT', 'IDEA'] as const;
export type AiNoteKind = (typeof AI_NOTE_KINDS)[number];
export interface AiDesignerNote {
  kind: AiNoteKind;
  text: string;
}
/** AI-15: the language the designer notes are written in (the UI language). */
export type AiNoteLocale = 'tr' | 'en';

/** The review state the panel edits and `mergeAiProposal` consumes. */
export interface AiSelection {
  removedSlots: ReadonlySet<string>;
  removedItems: ReadonlySet<string>;
  skipBaseboard: boolean;
  skipLightPreset: boolean;
  swaps: Readonly<Record<string, { productId: string }>>;
}

export const ALL_SELECTED: AiSelection = {
  removedSlots: new Set(),
  removedItems: new Set(),
  skipBaseboard: false,
  skipLightPreset: false,
  swaps: {},
};

/** What the merge needs to know about the request that produced the proposal. */
export interface AiMergeContext {
  /** The request was `PLACE_ONLY` with "benimkileri de düzenle": items of the current scene may move. */
  allowMove?: boolean;
  /** The scene the request carried; only used to find what a target-less (pre-S1) receipt changed. */
  baseline?: SceneDocument;
}

/** Id of the single synthetic "Kaplamalar" row used for FINISH slots without a `target`. */
export const FINISHES_SLOT_ID = '__finishes';

export interface ProposeBody {
  requestKey: string;
  baseVersion: number;
  brief: string;
  /** AI-14 F8 (D1): optional; both bounds or none. */
  priceBand?: { min: number; max: number };
  mode: AiMode;
  allowMoveManual?: true;
  pinnedProductIds?: string[];
  /** AI-15: the UI language for the designer notes; part of the server's request hash (tr hashes like no locale). */
  locale?: AiNoteLocale;
  scene: SceneDocument;
}

export interface AlternativesRequest {
  requestKey: string;
  slotId: string;
  exclude?: string[];
  maxUnitPrice?: number;
  limit?: number;
}

export interface AlternativesResponse {
  alternatives: { productId: string; unitPrice: number }[];
  more: boolean;
}

export interface AcceptRequest {
  requestKey: string;
  applied?: { itemCount: number; totalTry: number };
}
