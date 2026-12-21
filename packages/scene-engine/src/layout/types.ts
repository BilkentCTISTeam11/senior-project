import type { AnchorType, PlacedItem, RoomDocument, RoomType, SceneDocument, Vec2 } from '@keyif/scene-schema';
import type { DeviceTier, FixtureDims } from '../lighting';
import type { ProductDims, ValidationResult } from '../validation';
import type { LayoutRelationError } from './relations';


export interface LayoutRequest {
  itemId: string;
  productId: string;
  variantId: string | null;
  assetVersion: number;
  anchor: AnchorType;
  /**
   * AI-07 E10 (spec 3.1): the slot priority, an integer 0-5 (higher is more important). Optional: when no request carries this
   * or `essential`, the solve is exactly E9. Read only through `importanceOf`.
   */
  priority?: number;
  /** AI-07 E10: a must-have, pinned or moved item (never traded or yielded). Read only through `importanceOf`. */
  essential?: boolean;
}

/**
 * AI-31 section 3: what the API knows about the room beyond its geometry (resolved in `apps/api`, never guessed here). `openings` is
 * sorted by id and `servingSources` by kind then id, so the same room always gives the same context.
 */
export interface LayoutContext {
  roomType?: RoomType;
  /** From `room.zones` (living + dining in one room). */
  zoneTypes?: { zoneId: string; roomType: RoomType | null }[];
  openings: { id: string; leadsTo: 'room' | 'outside' | 'unknown'; roomType?: RoomType }[];
  servingSources: { kind: 'kitchenDoor' | 'kitchenRun'; point: Vec2; openingId?: string }[];
  /** AI-31 C5: set to 'conversation' only when the request asked for a conversation seating intent (`seating.allSeatsView` is then n/a). Absent = tv or auto. */
  seatingIntent?: 'conversation';
}

export interface LayoutInput {
  room: RoomDocument;
  scene: SceneDocument;
  products: ReadonlyMap<string, ProductDims>;
  fixtures: ReadonlyMap<string, FixtureDims>;
  requests: LayoutRequest[];
  relations: unknown;
  allowMoveManual?: boolean;
  deviceTier?: DeviceTier;
  /** AI-29: rearrange without ghost obstacles (moved items still to be placed are no obstacle at their old pose). Off = HEAD. */
  dropMovedGhosts?: boolean;
  /** AI-31: room type, zones, opening targets, serving sources. Absent = today's behaviour; not part of the input hash. */
  context?: LayoutContext;
}

export type UnplacedReason =
  | 'INVALID_RELATION'
  | 'UNKNOWN_PRODUCT'
  | 'ANCHOR_NOT_ALLOWED'
  | 'FIXED_ITEM'
  | 'DEPENDENCY_UNPLACED'
  | 'DEPENDENCY_CYCLE'
  | 'NO_SUPPORT'
  | 'NO_WINDOW'
  | 'NO_WALL'
  | 'NO_FIT'
  | 'BLOCKED'
  | 'WALKWAY_BLOCKED'
  | 'SEARCH_LIMIT'
  | 'BASELINE_BLOCKED';

export interface LayoutResult {
  status: 'COMPLETE' | 'PARTIAL' | 'INVALID_INPUT' | 'BASELINE_BLOCKED';
  scene: SceneDocument;
  placed: PlacedItem[];
  unplaced: Array<{ itemId: string; reason: UnplacedReason; issueCodes: string[] }>;
  validation: ValidationResult;
  unreachableOpeningIds: string[];
  /** Attributed relation failures when `status` is INVALID_INPUT because of the relations; else empty. */
  relationErrors: LayoutRelationError[];
  litFixtureItemIds: string[];
  unlitFixtureItemIds: string[];
  /**
   * AI-07 E9a diagnostics: the search budget this solve used, against `LAYOUT_LIMITS.cost` and `.total` (validations). Read by
   * the eval replay so a budget cause of `SEARCH_LIMIT` is visible; never a behaviour input.
   */
  search: {
    cost: number;
    total: number;
    /**
     * AI-07 E9c (R7): group transactions run and the search cost they used; present only when a transaction ran. Summed over
     * every solve of the input (the E9d plain solve, the no-loss retry), so they describe search effort, not the returned scene:
     * a discarded solve's transactions count too.
     */
    transactions?: number;
    transactionCost?: number;
    /**
     * AI-07 E9d: present when the preference solve left an item unplaced for a search reason and the same input was solved
     * again without the E9d keys (`cost`, `total` and the transaction fields then sum both solves): which result was kept and
     * how many items the preference solve left unplaced.
     */
    preferenceResolve?: { kept: 'preference' | 'plain'; preferenceUnplaced: number };
    /**
     * AI-07 E9 no-loss retry: present when the kept solve left an item unplaced for lack of an admissible pose (`promoted`
     * items). `retry` / `first`: the input was solved once more with them first in the solve order (`cost`, `total` and the
     * transaction fields then include the retry) and the retry was kept or not; `relaxed`: that retry was not kept, and a
     * second one, where the roots sharing a named wall with them may stand side-on on it, was; `skipped`: no budget was left.
     */
    noLossRetry?: {
      kept: 'retry' | 'relaxed' | 'first' | 'skipped';
      promoted: number;
      /** The relaxed retry applied but was not kept: it ran and lost (`rejected`) or found no budget left (`skipped`). */
      relaxed?: 'rejected' | 'skipped';
    };
    /**
     * AI-07 E9e review finding 3: seats were re-seated (`reseatBesideChains`) and the winner left a standalone FLOOR item unplaced
     * for want of room, so the input was solved once more with re-seating off: kept, rejected by the keep rule, or skipped (no
     * budget left).
     */
    reseatFallback?: 'kept' | 'rejected' | 'skipped';
    /**
     * AI-07 E10b (spec 4.4.3): only with importance. The kept solve left an essential request unplaced for want of room
     * (`NO_FIT`, `WALKWAY_BLOCKED`), so the input was solved once more with the winner's variant, those essentials first and the
     * non-essential FLOOR items it placed last: kept, rejected by `keepWithImportance`, skipped (no budget left), or
     * `duplicate`: nothing to defer, the first variant and the no-loss retry's promote set, so it would only repeat that retry,
     * whose verdict is known (not kept); not solved (E10b review finding 2).
     */
    displaceRetry?: 'kept' | 'rejected' | 'skipped' | 'duplicate';
  };
}

/** Fixed limits are part of the public deterministic contract, not caller overrides. */
export const LAYOUT_LIMITS = Object.freeze({
  requests: 64,
  vertices: 64,
  perItem: 512,
  total: 32_768,
  /** Wall-clock proxy for the whole solve; see `solveLayout` (about 1 unit per microsecond). */
  cost: 3_000_000,
});
