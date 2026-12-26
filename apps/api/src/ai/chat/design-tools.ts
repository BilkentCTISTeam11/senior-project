import type { Tool } from '@anthropic-ai/sdk/resources/messages';
import { COMPARATIVE_AMOUNTS, DISPLACEMENT_DIRECTIONS, DISPLACEMENT_FRAMES, effectiveRoom, floorArea, blockedPoses, isExternalItem, itemDims, openingGeo, oppositeBlockedBy, wallBehindGapM, oppositeFeasible, wallBlockedBy, reachesSill, openingProductRefs, placedItemRotationY, freeBesideSides, resolveAgainstWall, resolveBesideSide, resolveOpeningSide, roomOpenings, summarizeCost, wallsOf, type CanonicalDestination, type ProductDims, type SpatialDestination } from '@keyif/scene-engine';
import { effectiveAnchor, RoomDocumentSchema, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { Injectable, Logger, NotFoundException, Optional } from '@nestjs/common';
import { z } from 'zod';
import { AppConfigService } from '../../config/app-config.service';
import { ProductsService } from '../../catalog/products.service';
import { PUBLIC_PRODUCT_INPUT } from '../../catalog/public-where';
import { PrismaService } from '../../prisma/prisma.service';
import { DesignsService } from '../../rooms/designs.service';
import { isValidSize, roomBounds, roomFit } from '../candidate-fit';
import { providerSchema } from '../provider-schema';
import { budgetKeyOf, CATEGORY_SLUGS, DEFAULT_BUDGET_SHARE, layerOf, ROOM_TYPES } from '../propose/vocabulary';
import type { BudgetSplit, Fit, Placement, ProductCard, RemoveItemCard, ReplaceCurrent, WallFinishPaint } from './chat.events';
import { curtainedWindowIds } from '../propose/code-placed';
import { seatingGroupsEnabled } from '../propose/seating-group';
import { idsGroupFailure, doorCentres, type PriorTurn, MOVE_TARGET_SELECTORS, nearestDoorM, REFERENCE_SELECTORS, resolveReference, resolveTargets, TARGET_SELECTORS, type ResolveContext, type ResolveFailure } from '../propose/target-resolver';
import { FOLLOW_UP_MODES, followUpDestinationOf, interactionDigest, interactionViewOf, lastAppliedOperation, operationReferenceIds, type InteractionContext } from '../propose/interaction-context';
import { makeDestinationSlotClauseSchema, canonicalFromSlots, canonicalOpeningIds, canonicalReferenceIds, openingRef, canonicalVeto, DESTINATION_SLOT_REFS, EXECUTOR_ONLY_SLOT_KINDS, PLAN_SLOT_KINDS, turningConflict, positionConflict, type SlotResolver, DestinationSlotClauseSchema, ExtraConstraintsSchema, MOVE_ITEM_IDS_MAX, targetedMoveEnabled, targetedMoveIds } from '../propose/targeted-move';
import { executorEligibility, targetedExecutorMode } from '../propose/targeted-executor';
import { betweenBrief, toolRecoveryEnabled } from '../propose/semantic-contract';
import { EXCHANGE_HINT, legacyGroupToPlan, normalizeRearrange, unsupportedNeedsActionsHint } from './tool-normalize';
import { residualKey, type RecoveryScope, type RecoverySink } from './recovery-turn';
import { actionPlanMode, PLAN_ACTIONS_MAX, PLAN_MODES, PLAN_UNSUPPORTED_MAX, PLAN_UNSUPPORTED_TEXT_MAX, PlanProposalSchema, vetoOfProposal, type PlanProposal } from '../propose/plan-proposal';
import { REMOVE_ITEMS_MAX, resolveRemoval, restingOn } from './remove-items';
import { fold, relevanceWords } from './search-expansion';
import { curtainAdvice, fitReport, isInterior, listOpenings, OPENING_WHICH, openingSpecView, resolveOpening, verdictRank, type AnyOpening, type OpeningSpecRow } from './opening-chat';
import { untrustedData } from './tool-data';
import { buildRoomBrief, ROOM_BUDGET_MAX, ROOM_STYLES, roomDesignEnabled } from './room-design';
import { colourToHex, deltaE, nearestPaint, parseHex, resolveWalls, WALL_SELECTORS, type CataloguePaint } from './wall-finish';

/**
 * FIX-01 R9: the farthest an item's centre can possibly get from where it stands inside the room, in any direction: the farthest floor corner
 * (the farthest point of a polygon is a vertex) minus the item's smaller half-extent. An upper bound, so only a surely impossible distance is refused.
 */
export function maxReachM(room: Pick<RoomDocument, 'floorPolygon'>, item: Pick<PlacedItem, 'position'>, dims: Pick<ProductDims, 'width' | 'depth'> | undefined): number {
  const farthest = Math.max(...room.floorPolygon.map(([x, z]) => Math.hypot(x! - item.position.x, z! - item.position.z)));
  return Math.max(0, farthest - (dims ? Math.min(dims.width, dims.depth) / 2 : 0));
}
const id = z.string().uuid();
const designInput = z.object({ designId: id }).strict();
const fitInput = designInput.extend({ productId: id });
/** An empty string or empty list from the model means "not given". */
const given = (value: unknown) => (value === '' || (Array.isArray(value) && value.length === 0) ? undefined : value);
const rearrangeInput = designInput.extend({
  arrangeVariant: z.literal('different').optional().describe('Only when the user explicitly wants a different arrangement. Omit for generic logical arrangement.'),
  note: z.string().trim().max(200).optional(),
  addProductIds: z.preprocess(given, z.array(id).max(12).refine((ids) => new Set(ids).size <= 6).optional()).optional(),
});
/** AI-29: with env AI_SEATING_GROUPS the tool also takes `intent`; without it the schema (and the model-facing definition) is unchanged. */
const seatingFields = {
  intent: z.enum(['auto', 'tv', 'conversation']).optional(),
};
/** AI-30 Y2: the targeted-move fields, present in the tool schema only with env AI_TARGETED_MOVE (independent of AI_SEATING_GROUPS). */
const targetedFields = {
  /** Targeted move, alternative to moveTargets: itemIds (from get_my_design) of the existing items the user named. */
  moveItemIds: z.array(z.string().min(1).max(128)).min(1).max(MOVE_ITEM_IDS_MAX).refine((ids) => new Set(ids).size === ids.length).optional(),
  /** Targeted move (preferred): describe the items; the SERVER measures the room and picks them (or answers ITEM_AMBIGUOUS). All fields required: the provider caps optional parameters. */
  moveTargets: z.array(z.object({ category: z.string().trim().min(1).max(60), selector: z.enum(MOVE_TARGET_SELECTORS) }).strict()).min(1).max(MOVE_ITEM_IDS_MAX).optional(),
  /** The fixed item the move refers to, described the same way or by itemId. Never one of the moved items. */
  moveReference: z.object({ category: z.string().trim().min(1).max(60), selector: z.enum(REFERENCE_SELECTORS) }).strict().optional(),
  /**
   * S1.2.1: a BETWEEN request ("put the lamp between the sofa and the armchair") names TWO fixed items, described like `moveReference`.
   * Exactly two entries; the server resolves each one (never the same item twice, never a moved one) and never invents a missing one.
   */
  moveReferences: z.array(z.object({ category: z.string().trim().min(1).max(60), selector: z.enum(REFERENCE_SELECTORS) }).strict()).min(1).max(2).optional(),
  /**
   * S1.3: a FOLLOW-UP of the last APPLIED movement ("a bit more", "less", "the other way", "again"). The server derives the target, the
   * reference, the frame and the destination from that operation and the mode; the model only says which mode (and the amount when the user
   * gave one). more = same direction, `amount` or little; less = opposite direction, `amount` or slight; reverse = opposite, same amount;
   * repeat = the same movement.
   */
  followUp: z.object({ mode: z.enum(FOLLOW_UP_MODES), amount: z.enum(COMPARATIVE_AMOUNTS).optional() }).strict().optional(),
  /**
   * S1.4: WHERE the item goes, as 1-2 structured clauses (the canonical intent). `ref1` / `ref2` are the first / second of
   * moveReference(s); the model never writes an item id. closer / farther {ref, amount | distanceM}, near {ref}, distance {ref, distanceM},
   * displacement {direction, amount | distanceM, ref for toward / away}, between {ref: ref1, otherRef: ref2}. With the targeted executor `on` the kinds
   * facing, beside, against_wall, rotate, in_front_of, corner and opposite are advertised too (FIX-01 Parts 5-9); with it off the schema lists the six plan
   * kinds only. Not expressible (so omit `destination` and let the note carry it): centred on an item or a zone, under / on something.
   */
  destination: z.preprocess(given, z.array(DestinationSlotClauseSchema).min(1).max(2).optional()),
  /** S1.4: spatial constraints of the request that `destination` cannot say (short phrases); only meaningful together with `destination`. Never dropped: the arrangement step still has to honour them. */
  extraConstraints: z.preprocess(given, ExtraConstraintsSchema.optional()),
  /** S1.3: objects the user explicitly forbade moving ("don't move the chair"), described like moveTargets. Never one of the moved items. */
  keepTargets: z.array(z.object({ category: z.string().trim().min(1).max(60), selector: z.enum(MOVE_TARGET_SELECTORS) }).strict()).min(1).max(MOVE_ITEM_IDS_MAX).optional(),
  /** An empty string from the model means "not given" (live test: "" made the whole call INVALID_TOOL_INPUT). */
  moveReferenceItemId: z.preprocess((value) => (typeof value === 'string' && value.trim() === '' ? undefined : value), z.string().min(1).max(128).optional()),
};
/**
 * S2.3: the coordinated multi-action fields, present in the tool schema only with env AI_ACTION_PLAN_EXECUTOR != off (and AI_TARGETED_MOVE).
 * Each action names ONE item to move by descriptor (like moveTargets), its movement mode, the fixed items it refers to (like moveReferences,
 * ref1 / ref2 are ITS references) and a structured destination. dependsOn / jointWith are 1-based action numbers. `unsupported` lists the
 * requirements of the message the model cannot express: they are never dropped (the server refuses the plan as unsupported).
 */
const actionLinks = z.preprocess(given, z.array(z.number().int().min(1).max(PLAN_ACTIONS_MAX)).min(1).max(PLAN_ACTIONS_MAX - 1).optional());
/** S3.1: the plan-only clause kind `original_pose_of` {ref} (exchange: end on the saved pose of the referenced item). Plan fields only; the S1 `destination` schema is unchanged. */
const PlanSlotClauseSchema = z.object({
  kind: z.enum([...PLAN_SLOT_KINDS, 'original_pose_of']), ref: z.enum(DESTINATION_SLOT_REFS).optional(), otherRef: z.literal('ref2').optional(),
  distanceM: z.number().finite().positive().max(100).optional(), direction: z.enum(DISPLACEMENT_DIRECTIONS).optional(), frame: z.enum(DISPLACEMENT_FRAMES).optional(), amount: z.enum(COMPARATIVE_AMOUNTS).optional(),
}).strict();
const planFields = {
  /** S3.1: 1 or more actions. A single plain move without unsupported / deferred stays on moveTargets (checked in `execute`). */
  actions: z.preprocess(given, z.array(z.object({
    target: z.object({ category: z.string().trim().min(1).max(60), selector: z.enum(MOVE_TARGET_SELECTORS) }).strict(),
    mode: z.enum(PLAN_MODES),
    references: z.preprocess(given, z.array(z.object({ category: z.string().trim().min(1).max(60), selector: z.enum(REFERENCE_SELECTORS) }).strict()).min(1).max(2).optional()),
    destination: z.array(PlanSlotClauseSchema).min(1).max(2),
    dependsOn: actionLinks, jointWith: actionLinks,
  }).strict()).min(1).max(PLAN_ACTIONS_MAX).optional()),
  unsupported: z.preprocess(given, z.array(z.string().trim().min(1).max(PLAN_UNSUPPORTED_TEXT_MAX)).min(1).max(PLAN_UNSUPPORTED_MAX).optional()),
  /** S3.1: parts of the request this card does not do and the model will handle with another tool / turn (for example painting a wall). */
  deferred: z.preprocess(given, z.array(z.string().trim().min(1).max(PLAN_UNSUPPORTED_TEXT_MAX)).min(1).max(PLAN_UNSUPPORTED_MAX).optional()),
};
const planAdvertised = () => targetedMoveEnabled() && actionPlanMode() !== 'off';
/** Every rearrange field; used to type the parsed input (the schema the model sees is `rearrangeFor()`). */
/** What the chat turn knows besides the tool arguments (S1.4). */
export interface ChatTurn {
  /** Internal owner-checked verifier read. This field is absent from every model tool schema. */
  semanticRead?: boolean;
  /** The user's own message of this turn, verbatim (at most 2000 characters); the model's `note` is not it. */ userRequest?: string;
  /** S3.1: the stored chat message `userRequest` came from; copied into the plan card so the server can bind the plan to it. Never invented here. */
  source?: { conversationId: string; messageId: string };
  /** S3.3 (AI_TOOL_RECOVERY=on only): filled by the tool with the typed error code, the authorised scope of a failed call and the normalisations applied. */
  recovery?: RecoverySink;
  /** FIX-01 R3: the previous user message and the candidate ids of an ITEM_AMBIGUOUS the previous turn ended with (derived from the conversation by the chat service). */
  prior?: PriorTurn;
  /** RD-1: the user's own text messages of the conversation, most recent first (role user, text blocks only; never tool results or assistant text). Read only by propose_room_design. */
  userTexts?: string[];
}
/**
 * FIX-01 Part 7: a WALL opening (door / window) as the reference of a move ("camın oraya", "kapıdan uzaklaştır"). Advertised ONLY with
 * AI_TARGETED_EXECUTOR=on (the clauses naming an opening are realised only by the executor), so executor-off schemas are unchanged. Every
 * field is required inside (the provider caps optional parameters): `which` '' and `wallNumber` 0 mean "not given".
 */
const openingReferenceFields = {
  moveOpening: z.object({
    opening: z.enum(['window', 'door']), which: z.enum(['', 'entrance', 'largest', 'smallest']), wallNumber: z.number().int().min(0).max(40),
  }).strict().optional(),
};
const rearrangeFullInput = rearrangeInput.extend({ ...seatingFields, ...targetedFields, ...openingReferenceFields, ...planFields });
/** The rearrange schema for the current flags: `intent` with AI_SEATING_GROUPS, the move fields with AI_TARGETED_MOVE, neither off. */
const rearrangeFor = (lenient = false) => {
  const seating = seatingGroupsEnabled(), targeted = targetedMoveEnabled();
  // The tool ADVERTISES the executor-only slot kinds only with the executor `on` (executor off / shadow: the pre-Part-6 kind list). PARSING stays lenient so
  // a model that still sends one gets the explanatory DESTINATION_UNSUPPORTED, not an opaque schema error.
  const targetedShown = lenient || targetedExecutorMode() === 'on' ? targetedFields : { ...targetedFields, destination: z.preprocess(given, z.array(makeDestinationSlotClauseSchema(PLAN_SLOT_KINDS)).min(1).max(2).optional()) };
  return seating || targeted ? rearrangeInput.extend({ ...(seating ? seatingFields : {}), ...(targeted ? targetedShown : {}), ...(targeted && targetedExecutorMode() === 'on' ? openingReferenceFields : {}), ...(planAdvertised() ? planFields : {}) }) : rearrangeInput;
};
const replaceInput = designInput.extend({ itemId: z.string().min(1).max(128), productId: id });
// A repeated id is a quantity (4 chairs = the same id four times); 12 in all, as many as one proposal takes.
const placementInput = designInput.extend({ productIds: z.array(id).min(1).max(12), note: z.string().trim().max(200).optional() });
const budgetInput = z.object({
  budgetTry: z.number().positive().max(100_000_000).refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6),
  roomType: z.enum(ROOM_TYPES),
  categories: z.array(z.enum(CATEGORY_SLUGS)).min(1).max(12).refine((values) => new Set(values).size === values.length).optional(),
}).strict();
/** Paint walls. Which walls: selectors the server measures, and/or the editor's wall numbers. Which paint: a colour (hex or words) and/or a catalogue paint product. */
const wallFinishInput = designInput.extend({
  walls: z.preprocess(given, z.array(z.enum(WALL_SELECTORS)).min(1).max(4).refine((values) => new Set(values).size === values.length).optional()),
  wallNumbers: z.preprocess(given, z.array(z.number().int().min(1).max(40)).min(1).max(8).refine((values) => new Set(values).size === values.length).optional()),
  colour: z.preprocess(given, z.string().trim().min(1).max(40).optional()),
  productId: z.preprocess(given, id.optional()),
}).refine((value) => Boolean(value.walls?.length || value.wallNumbers?.length) && Boolean(value.colour || value.productId));
/** Fit a door or window product into ONE opening. Which opening: its id from get_my_design, or a description the server resolves (kind, wall number, which). */
const openingProductInput = designInput.extend({
  productId: id,
  openingId: z.preprocess(given, z.string().min(1).max(64).optional()),
  kind: z.preprocess(given, z.enum(['DOOR', 'WINDOW']).optional()),
  which: z.preprocess(given, z.enum(OPENING_WHICH).optional()),
  wallNumber: z.preprocess(given, z.number().int().min(1).max(40).optional()),
});
/** Remove items. Which: descriptors the server resolves (category slug + selector, optionally one wall) and/or itemIds from get_my_design. An empty value or 0 means "not given". */
const notGiven = (value: unknown) => (value === '' || value === null || value === 0 || (Array.isArray(value) && value.length === 0) ? undefined : value);
const removeInput = designInput.extend({
  targets: z.preprocess(notGiven, z.array(z.object({ category: z.string().trim().min(1).max(60), selector: z.enum(TARGET_SELECTORS), wallNumber: z.preprocess(notGiven, z.number().int().min(1).max(40).optional()) }).strict()).min(1).max(REMOVE_ITEMS_MAX).optional()),
  itemIds: z.preprocess(notGiven, z.array(z.string().min(1).max(128)).min(1).max(REMOVE_ITEMS_MAX).refine((ids) => new Set(ids).size === ids.length).optional()),
}).refine((value) => Boolean(value.targets?.length || value.itemIds?.length));
/** RD-1 (AI_CHAT_ROOM_DESIGN=on only): a whole-room design request. Style is a closed list; the brief is built by the server from the user's own messages. */
const roomDesignInput = designInput.extend({
  style: z.preprocess(notGiven, z.enum(ROOM_STYLES).optional()),
  budgetMaxTry: z.preprocess(notGiven, z.number().int().positive().max(ROOM_BUDGET_MAX).optional()),
});
export const ROOM_DESIGN_DESCRIPTION = 'DESIGN / FURNISH / DECORATE / RESTYLE A WHOLE ROOM. Use for every request to design, furnish, decorate or restyle the whole room ("japandi bir salon tasarla", "odayı baştan dekore et", "bütün bir salon olsun", "design my living room in a scandinavian style"), never propose_placement; propose_placement stays for adding specific items. Pass designId, style ONLY when the user named one of the allowed styles (else omit), and budgetMaxTry ONLY when the user gave a maximum total budget in TRY (else omit). Do not write a brief: the server builds it from the user\'s own messages. It offers ONE pending card that opens the editor\'s room design review (Odayı tasarla); the review costs room-design credits and can change furniture, walls, floor, ceiling, curtains and lighting. Doors and windows change only if the user asked for them. Nothing changes until the user opens the review and applies it; word it as an offer and mention the credit cost. On NO_USER_TEXT ask the user to describe the room they want.';
const schemas = { get_my_rooms: z.object({}).strict(), get_my_design: designInput, check_fit: fitInput, propose_placement: placementInput, propose_rearrange: rearrangeInput, propose_replace: replaceInput, propose_wall_finish: wallFinishInput, propose_opening_product: openingProductInput, propose_remove: removeInput, plan_budget: budgetInput };
const schemasFor = (lenient = false) => ({ ...schemas, propose_rearrange: rearrangeFor(lenient) });
const descriptions: Record<keyof typeof schemas, string> = {
  get_my_rooms: 'Read the authenticated user\'s rooms and designs, at most 20 rooms and 20 design summaries in total.',
  get_my_design: 'Read an owned design: room dimensions, every opening (id, type DOOR/WINDOW/OPENING, wallNumber as the editor shows it, size, sill and swing in metres, fitted product), at most 40 item summaries and its current TRY cost.',
  check_fit: 'Rough size, free-floor and door/walkway check for a public product in an owned design. This is a necessary-condition screen, never a placement guarantee.',
  propose_placement: 'Offer a pending placement confirmation card for 1 to 12 public products in an owned design. For several of the same product repeat its id in productIds ("4 chairs around the table" = the chair id four times); never ask the user to place them one by one. When the user says WHERE (near the window, in the left corner, in front of the sofa, around the table, in line with the window) put that wish in note, in the user words, short; without a note the server chooses the spot. This does not change the design or run an AI proposal. The user must confirm in the editor. Never for doors or windows (use propose_opening_product). Curtains (perde) go on free windows, the server picks them.',
  propose_rearrange: 'Offer a pending confirmation card to rearrange existing items in an owned design. Use for tidy or fix-layout requests; no design changes or proposal runs until the user confirms.',
  propose_replace: 'Offer a pending confirmation card to replace a specific existing design item with a public placeable product. Read get_my_design to obtain itemId and productId; for same as item A use A\'s productId. No replacement runs until the user confirms.',
  propose_wall_finish: 'CHANGE WALL COLOUR / PAINT. Use this for every request to paint, recolour or change the colour of walls (for example "duvar rengini koyu yeşil yap", "make the walls beige", "TV duvarını lacivert boya"). Never say you cannot change wall colour and never ask the user to do it themselves: call this tool. It offers a pending confirmation card; the design changes only after the user applies it in the editor, so word the answer as an offer, not as done. Pass designId, the walls and the colour. walls = a list of: all (every wall), tv_wall, sofa_wall, bed_wall (the wall that item stands against), door_wall, window_wall, longest, shortest. wallNumbers = the wall numbers the editor shows ("Duvar 2" is 2); use them only when the user names a number or after a WALL_AMBIGUOUS answer. "All walls" or an unspecific "the room / the walls" means walls ["all"]. colour = the user\'s colour exactly as said (a hex like "#1f4d2b", or words like "koyu yeşil", "dark green", "açık gri"); do not translate or guess a hex. The server picks the perceptually nearest paint: a catalogue paint product when one is close, else the nearest paint of the editor\'s colour library, and returns `exact` and `paint` so you can say which paint it is and whether it is only a close match. productId (optional) = a specific paint product UUID the user chose. If the answer is WALL_AMBIGUOUS, ask the user ONE short question using wallNumber and lengthM, then call again with wallNumbers. Wallpaper, tile and floor or ceiling finishes are not handled by this tool.',
  propose_opening_product: 'CHANGE A DOOR OR WINDOW. Use for every request to replace, change or fit a door or window with a catalogue door/window product (for example "giriş kapısını ahşap bir kapıyla değiştir", "salondaki pencereye beyaz PVC pencere tak", "replace the front door"). Doors and windows are never free items: propose_placement and propose_replace refuse them. Pass designId, productId (a door/window product from search_products; use search_products with forOpening {designId, openingId, ...} to list only products that fit) and the opening: openingId from get_my_design, or describe it: kind (DOOR or WINDOW; defaults to the product type), which = only, entrance (the entrance door), largest, smallest, tv_wall, sofa_wall or bed_wall (the opening on that wall), wallNumber (the editor wall number). The server resolves it and answers OPENING_AMBIGUOUS with candidates when unclear: then ask ONE short question and call again with openingId. It checks the fit with the editor rule and offers a pending card; the design changes only after the user applies it, so word it as an offer. If the card says resize, tell the user the opening will be resized to the product size; a window keeps the opening\'s sill height. Undo takes the product back, not the opening size.',
  propose_remove: 'REMOVE / DELETE items of the design (kaldır, sil, çıkar, remove, delete; "klimayı kaldır", "remove the lamp"). Never say you cannot delete: call this. Pass designId and targets [{category, selector, wallNumber}] (category = the get_my_design category of the item; wallNumber only when the user names a wall, else 0) and/or itemIds from get_my_design. The server picks the items; on ITEM_AMBIGUOUS ask ONE short question, then call again. Items resting on a removed item go too. Offers a pending card; the user presses it to remove, so word it as an offer.',
  plan_budget: 'Split a TRY budget in cents over catalogue category slugs using the existing layer shares. roomType uses the app room-type enum. No purchases or design changes.',
};
const defaults: Partial<Record<(typeof ROOM_TYPES)[number], string[]>> = {
  BEDROOM: ['yatak', 'gardirop', 'komodin', 'avize-sarkit', 'hali', 'perde'],
  KIDS: ['cocuk-karyolasi', 'gardirop', 'calisma-masasi', 'avize-sarkit', 'hali'],
  DINING: ['yemek-masasi', 'sandalye', 'konsol-dresuar', 'avize-sarkit', 'hali'],
  KITCHEN: ['mutfak-dolabi', 'tezgah', 'buzdolabi', 'firin', 'avize-sarkit'],
  BATHROOM: ['lavabo-dolabi', 'klozet', 'dusakabin', 'duvar-aplik', 'fayans'],
  WC: ['lavabo', 'klozet', 'duvar-aplik', 'fayans'],
  OFFICE: ['calisma-masasi', 'calisma-koltugu', 'kitaplik', 'masa-lambasi', 'hali'],
  STUDY: ['calisma-masasi', 'calisma-koltugu', 'kitaplik', 'masa-lambasi', 'hali'],
  HALLWAY: ['ayakkabilik-portmanto', 'ayna', 'duvar-aplik', 'hali'],
  LAUNDRY: ['camasir-makinesi', 'kurutma-makinesi', 'dolap', 'plafonyer'],
  OUTDOOR: ['bahce-mobilyasi', 'semsiye-tente', 'bitki'],
  RETAIL: ['dolap', 'yemek-masasi', 'sandalye', 'ray-spot'],
};
/** Targeted-move guidance, appended to the rearrange description only with AI_TARGETED_MOVE. */
const TARGETED_MOVE_HINT = ' TARGETED MOVE: when the user names specific existing items to move (for example move the armchair near the door next to the other armchair, put the lamp in the corner, move the sofa to the window) call this with moveTargets, a list of {category, selector}: category = the category value get_my_design shows for the item (berjer, kanepe, ...), selector = only (the single item of that category), all, nearest_door, farthest_door, nearest_window, farthest_window, nearest_tv or farthest_tv. Do NOT pick an itemId yourself and do not guess which of two identical items is meant: the server measures the room and resolves it. When the user says where it goes relative to another item ("next to the other armchair") also give moveReference {category, selector} (selector other = the other item of that category that is not moving). BETWEEN ("put the lamp between the sofa and the armchair"): give moveReferences, a list of exactly TWO {category, selector} for both items (never moveReference alone); if you cannot name the second item ask the user, do not guess. FOLLOW-UPS AND CONTEXT: get_my_design returns `interaction` (selected items; lastApplied = the previous movement the user APPLIED; pending = not applied, never a previous movement). Selectors last_moved (targets of lastApplied), last_reference (its reference), selected (items selected in the editor) and other (the other item of that category than the last moved / selected one) name items by what the user just did. For a bit more, less, the other way, again about the last applied movement pass followUp {mode: more|less|reverse|repeat, amount only when the user gave one: slight|little|default|significant}; the server derives target, reference and direction from lastApplied. keepTargets [{category, selector}] lists objects the user explicitly forbade moving (for example do not move the chair, move the table closer: moveTargets table, keepTargets chair); never list a moved item there. On CONTEXT_STALE, CONTEXT_MISSING, NO_PREVIOUS_MOVEMENT or ITEM_AMBIGUOUS ask the user ONE short question; never guess an item or a direction. A movement the user did not describe (no destination in their words) is not a movement: ask where it goes. If the answer is ITEM_AMBIGUOUS, ask the user ONE short question using the candidates (atM, nearestDoorM) and call again after they answer. moveItemIds (itemId values from get_my_design) is only a fallback when no descriptor fits; when both are given the descriptor wins. ALWAYS put the user\'s instruction in note (required with moveTargets or moveItemIds, max 200 characters). Preserve comparisons, amounts, direction and all named references, for example "between the sofa and TV, closer to the TV". Only the resolved items move; every other item stays exactly where it is. Never use these for tidy or fix-layout requests of the whole room, and never list items the user did not name. DESTINATION (the structured intent; use it whenever you can state where the item goes completely): pass destination, 1 or 2 clauses {kind, ref, ...}. ref ref1 / ref2 = the first / second item of moveReference / moveReferences (you never write an item id). closer / farther {ref, amount: slight|little|default|significant, or distanceM}; near {ref}; distance {ref, distanceM} (that far from ref); displacement {direction: left|right|forward|backward (as the user sees the room), north|south|east|west, or toward|away (with ref), and amount or distanceM}; between {ref: ref1, otherRef: ref2}. Distances are in metres (10 cm = 0.1): copy every number+unit the user said into distanceM exactly, and never invent a number or amount the user did not say (a vague "a little" is amount little). A compound request uses two clauses ("between the sofa and the TV, a bit closer to the TV": between {ref1, ref2} + closer {ref2, amount little}). destination only holds what it can say: if the user also asks for something it cannot (in the corner, facing the sofa, on the table, next to the window, centred on something), keep the structured part in destination and copy every explicit remaining placement constraint into extraConstraints as a required short phrase. Omit preferences and inferred constraints. If none of the placement can be expressed in destination, send the requirements in extraConstraints without destination and give the complete instruction in note. Without a destination in the user words, ask. On MISSING_QUANTITY, CONTRADICTORY, PROHIBITED_BY_USER, AMBIGUOUS_INSTRUCTION, DESTINATION_SLOT_UNRESOLVED, DESTINATION_INVALID or DESTINATION_INFEASIBLE (the distance does not fit the room: say the maximum in maxFeasibleM) ask the user ONE short question; PROHIBITED_BY_USER means do not move. For "in line with the window" moves, pass the wording verbatim in note (for example "table in line with the window") so the arrangement step can handle it.';
/** S2.3: appended only when `actions` is advertised. */
/** FIX-01 Part 6: the executor-only destination kinds, taught only while the targeted executor is `on` (otherwise the server answers DESTINATION_UNSUPPORTED). */
const EXECUTOR_KINDS_HINT = ' TURNS AND PLACEMENT AGAINST ITEMS / WALLS (more destination kinds; the user\'s own words choose them): facing {ref} = the item turns to face ref ("koltuk televizyona baksın", "TV\'ye doğru çevir", "face the TV"); beside {ref, arg} = next to ref, arg = left|right ONLY when the user said sol / sağ (left / right), otherwise omit arg and the server picks the side ("masanın yanına", "yan yana koy", "next to the table"); arg = both for exactly TWO moved items, one on each side ("TV ünitesinin iki yanına", "pencerenin iki yanına", "on both sides of the window": moveTargets lists both items, e.g. selector all); against_wall {arg} = back flat against a wall ("duvara yasla", "duvara daya", "against the wall"); arg = the wall NUMBER the user said ("3"), or nearest | behind (the wall behind the item), or opposite-window | opposite-door ("pencerenin karşısındaki duvara yasla" = the wall facing the window / door wall), omit for nearest; rotate {arg} = turn in place, arg = the degrees as text ("90 derece döndür", "çevir", "turn it 90 degrees"; positive = counter-clockwise seen from above, i.e. a turn to the item\'s left, negative = to its right; a turn with no direction word is its number as said; 1 to 359 only). "Yerinden oynatma, sadece döndür" is a rotate, not a refusal. Do NOT combine rotate with facing or against_wall. in_front_of {ref, distanceM?} = in the front zone of ref ("kanepenin önüne koy", "sehpayı kanepenin önüne al", "in front of the sofa"; distanceM = the gap only when the user said a number); opposite {ref} = on the far side of ref\'s front axis at viewing distance, FACING it ("televizyonun karşısına koy", "karşısına", "opposite the TV": use opposite, never facing alone, never extraConstraints); corner = flush in a room corner ("köşeye koy", "boş köşeye", "in a corner"; no arg: the server picks the nearest convex corner the item fits in, never blocking the door or a window). With SEVERAL targets (moveTargets selector all, "iki ayrı köşeye", "her biri farklı köşeye") corner ALREADY means a different corner for each: never add extraConstraints ("farklı köşelerde") and never use actions for it: one single card with corner. A DOOR or WINDOW as the reference: moveOpening {opening: window|door, which: ""|entrance|largest|smallest, wallNumber: 0 or the wall number} (instead of moveReference; slot ref1 then means that opening): "camın oraya / pencerenin yanına koy" = beside {ref: ref1} or near {ref: ref1} (a tall item goes BESIDE the window span, never in front of the glass; omit arg unless the user said sol / sağ), "pencereye doğru 50 cm" = displacement {direction: toward, ref: ref1, distanceM: 0.5}, "kapıdan uzaklaştır" = farther {ref: ref1}, "kapıya yaklaştır" = closer {ref: ref1}. "Kapının önüne koy" never blocks the door: near {ref: ref1} puts the item beside the door; if the user insists on standing in the doorway, say in ONE short sentence that the door must stay clear. "Pencerenin önüne koy" = in_front_of {ref: ref1} for a LOW item (below the sill); a TALL item (it reaches the sill) would block the window: say so in ONE short sentence and offer beside / next to the window instead (the server never places it in front of the glass). A door is never "in front of": near {ref: ref1} or explain. away_from_wall {distanceM} = the item moves that far along its OWN front, away from the wall behind it ("duvardan 20 cm ayır / uzaklaştır", "away from the wall"): never displacement away without a reference item. "Pencerenin önüne al, dışarıyı izleyeyim" = in_front_of {ref: ref1} (low item) AND facing {ref: ref1} (the same opening: it turns toward it); a window or door may also be the facing target alone ("pencereye baksın"). Openings are not items: never give them to moveReference, distance or between. With these kinds listed, facing an item, beside an item, against a wall and turning are NOT extraConstraints (ignore any earlier example that puts "facing the sofa" or "next to the window" there for an ITEM or wall); extraConstraints stays for style, colour, symmetry and what no kind can say (on the table). Two identical items with "ikisini de / both / iki X\'i de": moveTargets [{category, selector: all}] (both move; never ask which one).';
const PLAN_HINT = ' COORDINATED PLAN: when ONE user message asks for 2 to 8 movements of DIFFERENT existing items ("move the chair near the table and the lamp next to the sofa"), call this ONCE with actions instead of moveTargets: each action {target {category, selector}, mode, references [{category, selector}] (ref1 / ref2 of THAT action; never the item that moves in that action), destination (the same structured clauses as above), dependsOn / jointWith (1-based action numbers)}. mode: move = the item must actually move (default for "move / put / take"), achieve = the final layout must satisfy the clause (it may already hold), maintain = it must hold before AND after ("keep the armchair next to the table"). An action that needs another item to move first lists it in dependsOn; two actions that must be solved together list each other in jointWith. EVERY part of the message that THIS card does not do must be named, never omitted: unsupported = you cannot express it (in the corner, facing the sofa, on the table); deferred = ONLY an operation an existing tool performs and you will call in your next message (changing a wall colour with propose_wall_finish); unsupported = everything no tool can do (wallpaper, tile, floor or ceiling finishes, in the corner, facing the sofa, on the table). Short phrases. Such a card is a PARTIAL plan the user approves knowing what it leaves out; a single action is allowed when it carries unsupported or deferred. SWAP / EXCHANGE POSITIONS ("swap the table and the armchair"): two actions, each with ONE clause {kind: original_pose_of, ref: ref1} where ref1 is the OTHER item (never combine it with another clause, mode move), and each lists the other in jointWith; put no number in it. Several different numbers: put each number in the action it belongs to, exactly as the user paired them; the server cannot check the pairing, so the user will be asked to approve it. keepTargets and note work as above. Never combine actions with moveTargets, moveReference(s), destination, followUp or addProductIds. One card is returned; never split a multi-action request into several single-item calls.';
/** S3.3: appended only with AI_TOOL_RECOVERY=on (flag off: the description is byte-identical). How to express what the first live attempts got wrong. */
const RECOVERY_HINT = ' CALL SHAPE (checked by the server; a wrong shape costs the user\'s one retry): an EXCHANGE has exactly two actions and EACH one names the OTHER item in references ([{category, selector}], never empty) next to its single {kind: original_pose_of, ref: ref1} clause, mode move, each listing the other in jointWith. When the message also asks for something this card does not do (painting, a corner, facing), use actions (even ONE action is valid) together with deferred / unsupported; moveTargets cannot carry deferred or unsupported. Quantities: put exactly the number the user said in metres ("half a metre" = 0.5, "yarım metre" = 0.5, 30 cm = 0.3).';
const descriptionFor = (name: keyof typeof schemas) => (name === 'propose_rearrange' && targetedMoveEnabled() ? descriptions[name] + TARGETED_MOVE_HINT + (targetedExecutorMode() === 'on' ? EXECUTOR_KINDS_HINT : '') + (actionPlanMode() !== 'off' ? PLAN_HINT + (toolRecoveryEnabled() ? RECOVERY_HINT : '') : '') + ' If the user asks to move an existing item and add products in the same message, call propose_rearrange once with the move fields and addProductIds (public product UUIDs, repeat a UUID for quantity, at most 12 IDs and 6 distinct products).' : descriptions[name]);
/** A paint this close to the requested colour counts as the same colour. */
const EXACT_DELTA_E = 2.5;
const text = (value: string, max = 160) => value.slice(0, max);
const round = (n: number, digits = 1) => Math.round(n * 10 ** digits) / 10 ** digits;
function productCard(p: Awaited<ReturnType<ProductsService['detailForAiById']>>): ProductCard {
  return { id: p.id, slug: p.slug, name: text(p.name), price: p.price, currency: p.currency,
    vendor: text(p.vendor.companyName), category: text(p.category.name), dimsCm: { width: p.width * 100, depth: p.depth * 100, height: p.height * 100 },
    colours: p.colours.slice(0, 10).map((v) => text(v, 40)), styleTags: p.styleTags.slice(0, 10).map((v) => text(v, 40)), image: p.images[0]?.url ?? null };
}
function productCardWithQuantity(product: Parameters<typeof productCard>[0], productIds: readonly string[]) {
  const quantity = productIds.filter((id) => id === product.id).length;
  return { ...productCard(product), ...(quantity > 1 ? { quantity } : {}) };
}
/** A door/window product is fitted into an opening, never placed as a free item (it would be OPENING_PRODUCT_AS_ITEM on save). */
const openingAsItem = (productId: string) => ({ content: untrustedData({ error: 'OPENING_PRODUCT_NOT_AN_ITEM', productId, hint: 'This is a door or window product: it cannot be placed or used as a free item. Call propose_opening_product with this productId and the opening (openingId from get_my_design, or kind and which).' }), is_error: true as const });
/** The opening-filter part of search_products (tools.ts passes its validated fields). */
export interface OpeningSearch { designId?: string; openingId?: string; openingKind?: 'DOOR' | 'WINDOW'; openingWidthCm?: number; openingHeightCm?: number; query?: string; category?: string; priceMin?: number; priceMax?: number; limit: number }
const OPENING_SEARCH_SCAN = 150;
/** The typed error code of a tool error content (`<UNTRUSTED_DATA>` JSON with an `error` field). */
const errorCodeOf = (content: string): string | undefined => {
  try { const parsed = JSON.parse(content.slice(content.indexOf('\n') + 1, content.lastIndexOf('\n'))) as { error?: unknown }; return typeof parsed.error === 'string' ? parsed.error : undefined; } catch { return undefined; }
};
/** The destination kinds a tool error's hint offered as the way out (`offeredKinds`). */
const offeredKindsOf = (content: string): string[] => {
  try { const parsed = JSON.parse(content.slice(content.indexOf('\n') + 1, content.lastIndexOf('\n'))) as { offeredKinds?: unknown }; return Array.isArray(parsed.offeredKinds) ? parsed.offeredKinds.filter((k): k is string => typeof k === 'string') : []; } catch { return []; }
};
export interface ChatDesignToolResult { content: string; is_error?: boolean; placement?: Placement; fit?: Fit; budget?: BudgetSplit }

/**
 * Tools sent WITHOUT provider strict mode. The provider compiles every strict tool of a request into one grammar and rejects the
 * whole turn with 400 "compiled grammar is too large" (live 2026-11-13, after propose_wall_finish was added). These large proposal
 * tools are still validated by their zod schema in `execute`, and an invalid call gets INVALID_TOOL_INPUT with the field names.
 */
/** A loose tool compiles no grammar, so the strict-mode ceiling of optional properties does not apply to it (zod still validates every call). */
const LOOSE_MAX_OPTIONAL_PARAMS = 20;
/** S2.3: the nested per-action fields (clauses, references, links) count as optional properties; the loose rearrange tool compiles no grammar, so its ceiling is raised only while `actions` is advertised (flag off: unchanged 20). */
const LOOSE_MAX_OPTIONAL_PARAMS_PLAN = 40;
export const LOOSE_TOOLS: ReadonlySet<string> = new Set(['propose_rearrange', 'propose_wall_finish', 'propose_opening_product', 'propose_remove', 'propose_room_design', 'search_products', 'plan_budget']);

/** PRO-V1-8: what the chat calls an off-platform product; the name the designer typed is never sent to the AI provider. */
const EXTERNAL_ITEM_NAME = 'Platform dışı ürün';

/** Owner-scoped tools (reads, and propose_* tools that only prepare pending cards); no user identity is ever accepted from a model argument. */
@Injectable()
export class ChatDesignTools {
  private readonly logger = new Logger(ChatDesignTools.name);
  readonly definitions: Tool[] = [...Object.entries(schemasFor()).map(([name, schema]) => ({
    name, description: descriptionFor(name as keyof typeof schemas), strict: !LOOSE_TOOLS.has(name),
    input_schema: providerSchema(schema, LOOSE_TOOLS.has(name) ? { maxOptionalParams: name === 'propose_rearrange' && planAdvertised() ? LOOSE_MAX_OPTIONAL_PARAMS_PLAN : LOOSE_MAX_OPTIONAL_PARAMS } : {}).schema as Tool['input_schema'],
  })), ...(roomDesignEnabled() ? [{ name: 'propose_room_design', description: ROOM_DESIGN_DESCRIPTION, strict: false, input_schema: providerSchema(roomDesignInput, { maxOptionalParams: LOOSE_MAX_OPTIONAL_PARAMS }).schema as Tool['input_schema'] }] : [])];
  constructor(private readonly prisma: PrismaService, private readonly designs: DesignsService, private readonly products: ProductsService, @Optional() private readonly config?: AppConfigService) {}

  /** Public wall paint products (a SURFACE product for walls with a paint colour), or just `only` when asked for one. */
  private async wallPaints(only?: string): Promise<CataloguePaint[]> {
    const rows = await this.prisma.product.findMany({
      where: { ...PUBLIC_PRODUCT_INPUT, kind: 'SURFACE', ...(only ? { id: only } : {}), surface: { is: { targets: { has: 'WALL' }, paintHex: { not: null } } } },
      orderBy: [{ name: 'asc' }, { id: 'asc' }], take: 300,
      select: { id: true, slug: true, name: true, vendor: { select: { companyName: true } }, surface: { select: { paintHex: true } }, images: { orderBy: { sortOrder: 'asc' }, take: 1, select: { url: true } } },
    });
    return rows.flatMap((row) => {
      const hex = parseHex(row.surface?.paintHex ?? '');
      return hex ? [{ id: row.id, slug: row.slug, name: text(row.name), hex, vendor: text(row.vendor.companyName), image: row.images[0]?.url ?? null }] : [];
    });
  }

  /**
   * search_products with an opening filter: the public door/window products that fit ONE opening by the editor's own rule
   * (`effectiveFit`, so the stretch tolerance is the engine's), marked `fits` or `needs_opening_resize`; for a window and the curtain
   * category, the curtains whose width suits that window. The target is an opening of an owned design (designId + openingId, or a
   * description) or a bare kind and size. A page of the generic search would rarely hold a fitting product, so this reads up to
   * OPENING_SEARCH_SCAN public rows of the right opening type and classifies them all.
   */
  async searchForOpening(userId: string | undefined, q: OpeningSearch): Promise<{ content: string; is_error?: boolean; products?: ProductCard[] }> {
    const fail = (error: string, extra: Record<string, unknown> = {}) => ({ content: untrustedData({ error, ...extra }), is_error: true });
    try {
      let room: RoomDocument | undefined;
      let scene: SceneDocument | undefined;
      let opening: AnyOpening;
      if (q.designId) {
        if (!userId) return fail('NOT_FOUND');
        const owned = await this.assertOwner(userId, q.designId);
        room = owned.room; scene = owned.design.scene;
        const catalogue = await this.designs.catalogFor(scene);
        const resolved = resolveOpening({ room, items: scene.items, categoryOf: (item) => catalogue.dims.get(item.productId)?.categorySlug, scene }, { openingId: q.openingId, kind: q.openingKind });
        if (!resolved.ok) { const { ok: _ok, ...failure } = resolved; return fail(failure.error, failure); }
        opening = resolved.opening;
      } else if (q.openingKind && q.openingWidthCm && q.openingHeightCm) {
        // No design: a bare size. No wall context, so a patch is never checked against neighbours or the ceiling.
        opening = { id: 'size', wallIndex: 0, type: q.openingKind, width: q.openingWidthCm / 100, height: q.openingHeightCm / 100, sillHeight: q.openingKind === 'WINDOW' ? 0.9 : 0, offset: 0, swing: 'NONE' };
      } else return fail('INVALID_TOOL_INPUT', { fields: ['designId', 'openingKind', 'openingWidthCm', 'openingHeightCm'], hint: 'Pass forOpening: designId with openingId (or kind to resolve it), or kind with widthCm and heightCm.' });
      if (opening.type === 'OPENING') return fail('OPENING_TAKES_NO_PRODUCT', { hint: 'A plain wall opening has no door or window to fit a product into.' });
      const type = opening.type;
      const curtainMode = type === 'WINDOW' && q.category === 'perde';
      if (curtainMode && (!room || !scene)) return fail('INVALID_TOOL_INPUT', { fields: ['designId'], hint: 'Curtain fit needs forOpening with designId and the window openingId.' });
      const rows = await this.prisma.product.findMany({
        where: { ...PUBLIC_PRODUCT_INPUT, kind: 'OBJECT', assets: { some: { isCurrent: true, status: 'VALIDATED' } },
          ...(curtainMode ? { category: { slug: 'perde' } } : { opening: { is: { openingType: type } } }),
          ...(q.priceMin !== undefined || q.priceMax !== undefined ? { price: { ...(q.priceMin !== undefined ? { gte: q.priceMin } : {}), ...(q.priceMax !== undefined ? { lte: q.priceMax } : {}) } } : {}) },
        orderBy: [{ name: 'asc' }, { id: 'asc' }], take: OPENING_SEARCH_SCAN,
        select: { id: true, slug: true, name: true, price: true, currency: true, width: true, depth: true, height: true, colours: true, styleTags: true, materials: true,
          vendor: { select: { companyName: true } }, category: { select: { name: true } }, images: { orderBy: { sortOrder: 'asc' }, take: 1, select: { url: true } }, opening: true, curtain: true },
      });
      const words = relevanceWords(q.query ?? '');
      const relevance = (row: (typeof rows)[number]) => { const hay = fold(`${row.name} ${row.slug} ${row.colours.join(' ')} ${row.styleTags.join(' ')} ${row.materials.join(' ')}`); return words.filter((word) => hay.includes(word)).length; };
      const layers = Boolean(this.config?.get('CURTAIN_LAYERS_ENABLED'));
      const curtained = curtainMode ? curtainedWindowIds(room!, scene!, (productId) => rows.find((row) => row.id === productId)?.width ?? null, layers) : new Set<string>();
      const excluded: Record<string, number> = {};
      const kept: { row: (typeof rows)[number]; rank: number; fit: Record<string, unknown> }[] = [];
      for (const row of rows) {
        if (curtainMode) {
          const advice = curtainAdvice(room!, scene!, row.width, curtained).find((entry) => entry.openingId === opening.id);
          if (!advice || advice.verdict === 'NARROW' || advice.verdict === 'WALL_TOO_SHORT') { const key = advice?.verdict ?? 'WINDOW_NOT_ON_OUTER_WALL'; excluded[key] = (excluded[key] ?? 0) + 1; continue; }
          kept.push({ row, rank: advice.verdict === 'FITS' ? 0 : 1, fit: { verdict: advice.verdict === 'FITS' ? 'fits' : 'wider_than_rail', railSpanCm: advice.railSpanCm, windowWidthCm: advice.windowWidthCm, ...(advice.hasCurtain ? { windowAlreadyHasCurtain: true } : {}) } });
        } else if (row.opening) {
          const report = fitReport(row.opening as OpeningSpecRow, row, opening, room);
          if (report.verdict === 'blocked' || report.verdict === 'wrong_type') { const key = report.verdict === 'blocked' ? `blocked_${report.blocked}` : 'wrong_type'; excluded[key] = (excluded[key] ?? 0) + 1; continue; }
          kept.push({ row, rank: verdictRank(report), fit: { verdict: report.verdict, ...(report.resizeToCm ? { openingBecomesCm: report.resizeToCm } : {}), ...(report.sillKeptCm !== undefined ? { sillKeptCm: report.sillKeptCm } : {}), ...(report.sillSetCm !== undefined ? { sillSetCm: report.sillSetCm } : {}) } });
        }
      }
      kept.sort((a, b) => a.rank - b.rank || relevance(b.row) - relevance(a.row) || Number(a.row.price) - Number(b.row.price) || (a.row.id < b.row.id ? -1 : 1));
      const top = kept.slice(0, q.limit);
      const cards: ProductCard[] = top.map(({ row }) => ({ id: row.id, slug: row.slug, name: text(row.name), price: Number(row.price), currency: row.currency, vendor: text(row.vendor.companyName), category: text(row.category.name),
        dimsCm: { width: row.width * 100, depth: row.depth * 100, height: row.height * 100 }, colours: row.colours.slice(0, 10).map((v) => text(v, 40)), styleTags: row.styleTags.slice(0, 10).map((v) => text(v, 40)), image: row.images[0]?.url ?? null }));
      const items = top.map(({ row, fit }, index) => ({ ...cards[index]!, ...(row.opening ? { opening: openingSpecView(row.opening as OpeningSpecRow) } : {}), ...(row.curtain ? { curtain: { type: row.curtain.curtainType } } : {}), fit }));
      const target = { ...(q.designId ? { openingId: opening.id, ...(isInterior(opening) ? { interiorWall: true } : { wallNumber: opening.wallIndex + 1 }) } : {}), type, widthCm: round(opening.width * 100), heightCm: round(opening.height * 100), sillCm: round(opening.sillHeight * 100) };
      return { content: untrustedData({ forOpening: target, items, considered: rows.length, ...(Object.keys(excluded).length ? { excluded } : {}),
        note: curtainMode ? `Only curtains whose width suits this window are listed (fits, or wider_than_rail which is still centred). Curtains hang on free windows by the proposal code: use propose_placement with the productId. Layered curtains ${layers ? 'are on' : 'need CURTAIN_LAYERS_ENABLED, which is off'}.`
          : 'Only products that fit this opening are listed: fits (within the editor tolerance) or needs_opening_resize (the opening is resized to the product when applied). Use propose_opening_product with the productId.' }), products: cards };
    } catch (error) {
      return fail(error instanceof NotFoundException ? 'NOT_FOUND' : 'CATALOG_UNAVAILABLE');
    }
  }

  /**
   * S2.3: the coordinated plan card. Resolves every descriptor with the same resolver as moveTargets / moveReferences, maps ref1 / ref2 to
   * real item ids with the same `canonicalFromSlots`, vetoes against the user's own words, and emits ONE rearrange card carrying the
   * (untrusted) `planProposal`. No LLM call; nothing here changes a design.
   */
  private async planCard(a: {
    designId: string; design: { version: number; scene: SceneDocument }; room: RoomDocument;
    actions: NonNullable<z.infer<typeof planFields.actions>>; unsupported: string[] | undefined; deferred: string[] | undefined;
    keepTargets: z.infer<typeof targetedFields.keepTargets>; note: string | undefined; interactionView: ResolveContext['interaction'] | undefined;
    turn: ChatTurn | undefined; fail: (error: string, extra?: Record<string, unknown>) => ChatDesignToolResult; refuse: (failure: ResolveFailure) => ChatDesignToolResult;
  }): Promise<ChatDesignToolResult> {
    const { fail, design } = a;
    if (actionPlanMode() === 'off' || !targetedMoveEnabled()) return fail('PLAN_DISABLED');
    const userRequest = a.turn?.userRequest?.trim();
    if (!userRequest) return fail('USER_REQUEST_REQUIRED', { hint: 'A coordinated plan is checked against the user\'s own message, which is not available here. Ask the user to repeat the request, or move the items one at a time.' });
    const catalogue = await this.designs.catalogFor(design.scene);
    const ctx: ResolveContext = { room: a.room, items: design.scene.items, categoryOf: (item) => catalogue.dims.get(item.productId)?.categorySlug };
    if (a.interactionView) ctx.interaction = a.interactionView;
    const at = (index: number, failure: ResolveFailure) => a.refuse({ ...failure, action: index } as unknown as ResolveFailure);
    const planned: PlanProposal['actions'] = [];
    const seen = new Set<string>();
    for (const [offset, action] of a.actions.entries()) {
      const number = offset + 1;
      const target = resolveTargets(ctx, [action.target]);
      if (!target.ok) return at(number, target);
      if (target.itemIds.length !== 1) return fail('ACTION_TARGET_NOT_SINGLE', { action: number, itemIds: target.itemIds, hint: 'Each action moves exactly ONE item. Use a selector that picks one item (only, nearest_door, ...), or split it into several actions. For ONE shared destination of several items (both lamps into different corners, both next to the sofa) do not use actions: use a single card with moveTargets (selector all) and a destination (corner, beside, near ...).' });
      const targetId = target.itemIds[0]!;
      // S3.1: a composition member (kitchen run, modular piece) is skipped by the editor merge: refuse it with a typed error instead of a card that reports a move that never happens.
      const carried = targetedMoveIds(design.scene.items, [targetId]) ?? new Set<string>();
      const member = design.scene.items.find((item) => carried.has(item.id) && item.compositionId !== undefined);
      if (member) return fail('COMPOSITION_MEMBER_UNSUPPORTED', { action: number, itemId: member.id, hint: 'This item belongs to a modular composition (kitchen run or modular set) and cannot be moved or carried by a plan. Tell the user it has to be moved in the editor, or ask what else they want.' });
      if (seen.has(targetId)) return fail('ACTION_TARGET_DUPLICATE', { action: number, hint: 'Two actions name the same item. Combine them into one action with up to two destination clauses.' });
      seen.add(targetId);
      // References exclude only THIS action's own target: another action's target is a legal reference (the plan orders them).
      const refs: string[] = [];
      for (const descriptor of action.references ?? []) {
        const resolved = resolveReference(ctx, descriptor, [targetId]);
        if (!resolved.ok) return at(number, resolved);
        refs.push(resolved.itemIds[0]!);
      }
      if (refs.length === 2 && refs[0] === refs[1]) return fail('REFERENCES_NOT_DISTINCT', { action: number, hint: 'The two references resolve to the same item. Describe two different items or ask the user.' });
      const links = (list: readonly number[] | undefined) => (list ?? []).map((n) => (Number.isInteger(n) && n >= 1 && n <= a.actions.length && n !== number ? `a${n}` : null));
      const dependsOn = links(action.dependsOn), jointWith = links(action.jointWith);
      if ([...dependsOn, ...jointWith].includes(null) || new Set([...dependsOn, ...jointWith]).size !== dependsOn.length + jointWith.length) {
        return fail('ACTION_LINK_INVALID', { action: number, hint: 'dependsOn / jointWith take the 1-based numbers of OTHER actions of this call, each once.' });
      }
      const linked = { ...(dependsOn.length ? { dependsOn: dependsOn as string[] } : {}), ...(jointWith.length ? { jointWith: jointWith as string[] } : {}) };
      // S3.1: the exchange clause. It stands alone, mode move, takes only ref1 (the other item), and carries no number.
      if (action.destination.some((clause) => clause.kind === 'original_pose_of')) {
        const [clause] = action.destination;
        const extra = clause ? Object.keys(clause).filter((key) => key !== 'kind' && key !== 'ref') : ['kind'];
        if (action.destination.length !== 1 || !clause || extra.length || clause.ref !== 'ref1' || action.mode !== 'move' || refs.length !== 1) {
          return fail('EXCHANGE_INVALID', { action: number, hint: toolRecoveryEnabled() ? EXCHANGE_HINT : 'original_pose_of is the ONLY clause of a mode move action, takes ref: ref1 and exactly one reference (the other item), and no number.' });
        }
        const referenceId = refs[0]!;
        if (carried.has(referenceId)) return fail('REFERENCE_IS_TARGET', { action: number, hint: 'The other item rests on the item that moves; name an item that does not travel with it.' });
        planned.push({ id: `a${number}`, targetId, mode: action.mode, destination: [{ kind: 'original_pose_of', referenceId }], ...linked });
        continue;
      }
      const built = canonicalFromSlots(action.destination as Parameters<typeof canonicalFromSlots>[0], refs);
      // Defence in depth: `PlanSlotClauseSchema` already admits only plan kinds, so this is unreachable today; it keeps a future widening of that schema from putting a turn / facing / beside / against_wall into a plan action.
      if (built.ok && built.destination.some((clause) => (EXECUTOR_ONLY_SLOT_KINDS as readonly string[]).includes(clause.kind))) return fail('DESTINATION_UNSUPPORTED', { action: number, hint: 'A plan action cannot turn or place against a wall; make that a separate single request.' });
      if (!built.ok) return fail(built.error, { action: number, reason: built.reason, hint: built.error === 'DESTINATION_SLOT_UNRESOLVED'
        ? 'Name the fixed item(s) of THIS action with references (ref1, ref2), or ask the user which item they mean.' : 'Fix the destination clauses of this action or ask the user ONE short question; do not guess.' });
      const travelling = targetedMoveIds(design.scene.items, [targetId]) ?? new Set<string>();
      if (canonicalReferenceIds(built.destination).some((itemId) => travelling.has(itemId))) return fail('REFERENCE_IS_TARGET', { action: number, hint: 'A destination cannot be relative to an item that moves in the same action (or rests on it).' });
      planned.push({ id: `a${number}`, targetId, mode: action.mode, destination: built.destination as SpatialDestination[], ...linked });
    }
    let keepItemIds: string[] | undefined;
    if (a.keepTargets) {
      const resolved = resolveTargets(ctx, a.keepTargets);
      if (!resolved.ok) return a.refuse(resolved);
      const overlap = resolved.itemIds.filter((itemId) => seen.has(itemId));
      if (overlap.length) return fail('KEEP_IS_MOVE_TARGET', { itemIds: overlap, hint: 'An item cannot be both moved and kept in place. Drop it from keepTargets or from the actions.' });
      keepItemIds = resolved.itemIds;
    }
    // `source` is the stored chat turn the caller (chat.service) passes; absent -> the card is still emitted and the server refuses it. Never invented here.
    const proposal: PlanProposal = { designId: a.designId, designVersion: design.version, userRequest, ...(a.turn?.source ? { source: { conversationId: a.turn.source.conversationId, messageId: a.turn.source.messageId } } : {}), actions: planned,
      ...(a.unsupported?.length ? { unsupported: a.unsupported } : {}), ...(a.deferred?.length ? { deferred: a.deferred } : {}), ...(keepItemIds?.length ? { keepItemIds } : {}) };
    const checked = PlanProposalSchema.safeParse(proposal);
    if (!checked.success) return fail('PLAN_INVALID', { fields: [...new Set(checked.error.issues.map((issue) => issue.path.join('.') || '(root)'))].slice(0, 5) });
    // S1.4 veto against the user's own words: prohibitions per action, quantities over all clauses (a number belongs to SOME action).
    const veto = vetoOfProposal(checked.data);
    if (veto) return fail(veto.reason, { ...(veto.detail ? { detail: veto.detail } : {}), ...(veto.actionId ? { action: Number(veto.actionId.slice(1)) } : {}),
      hint: veto.reason === 'PROHIBITED_BY_USER' ? 'The user said not to move it (or not that way). Do not move it; tell them in one short sentence, or ask what they want instead.'
        : veto.reason === 'AMBIGUOUS_INSTRUCTION' ? 'Part of the request could not be applied. Ask the user ONE short question; do not guess.'
        : 'A destination does not match the number the user said. Put exactly that number in the matching action\'s distanceM (metres: 10 cm = 0.1), or ask the user ONE short question.' });
    const note = a.note || userRequest.slice(0, 200);
    const placement: Placement = { designId: a.designId, kind: 'rearrange', designVersion: design.version, products: [], note, planProposal: checked.data };
    return { content: untrustedData({ kind: 'placement', pending: true, placement }), placement };
  }

  async assertOwner(userId: string, designId: string) {
    const design = await this.designs.get(userId, designId);
    // DesignsService.get checks the design owner; repeat room ownership/deletion before exposing its document.
    const room = await this.prisma.room.findFirst({ where: { id: design.roomId, userId, deletedAt: null }, select: { id: true, name: true, document: true } });
    if (!room) throw new NotFoundException();
    // LV-8 ADR-1 §3.4: the chat reasons about the room as designed (this design's layer merged), like propose does.
    return { design, room: effectiveRoom(RoomDocumentSchema.parse(room.document), design.scene) };
  }

  async execute(name: string, input: unknown, userId?: string, interaction?: InteractionContext, turn?: ChatTurn): Promise<ChatDesignToolResult> {
    const result = await this.executeTool(name, input, userId, interaction, turn);
    const sink = turn?.recovery;
    if (sink && name === 'propose_rearrange' && toolRecoveryEnabled()) {
      if (result.is_error) {
        const code = errorCodeOf(result.content);
        if (code) {
          sink.errorCode = code;
          if (userId) {
            sink.scope = await this.recoveryScope(userId, input, interaction).catch(() => undefined);
            if (sink.scope) {
              const raw = (typeof input === 'object' && input !== null ? input : {}) as { destination?: unknown };
              sink.scope.destKinds = (Array.isArray(raw.destination) ? raw.destination : []).flatMap((c) => (typeof (c as { kind?: unknown })?.kind === 'string' ? [(c as { kind: string }).kind] : []));
              const offered = offeredKindsOf(result.content);
              if (offered.length) sink.scope.offeredKinds = offered;
            }
          }
        }
      }
    }
    return result;
  }

  /**
   * S3.3: the scope a REPAIR of a failed propose_rearrange call may not leave: the items the first raw input named (resolved here by the server
   * with the same resolver, never taken from the model's second attempt), the items it kept, the modes it stated and its residual strings.
   * Undefined when any named target cannot be resolved or nothing movable was named: then the failure can only be a clarification.
   */
  private async recoveryScope(userId: string, input: unknown, interaction: InteractionContext | undefined): Promise<RecoveryScope | undefined> {
    const raw = (typeof input === 'object' && input !== null ? input : {}) as Record<string, unknown>;
    const designId = typeof raw.designId === 'string' && id.safeParse(raw.designId).success ? raw.designId : undefined;
    if (!designId) return undefined;
    const { design, room } = await this.assertOwner(userId, designId);
    const catalogue = await this.designs.catalogFor(design.scene);
    const ctx: ResolveContext = { room, items: design.scene.items, categoryOf: (item) => catalogue.dims.get(item.productId)?.categorySlug };
    const scoped = interaction && interaction.designId === designId ? interaction : undefined;
    const view = scoped ? interactionViewOf(scoped, design.version, design.scene.items) : undefined;
    if (view) ctx.interaction = view;
    const descriptor = (value: unknown) => { const parsed = z.object({ category: z.string().trim().min(1).max(60), selector: z.enum(MOVE_TARGET_SELECTORS) }).strict().safeParse(value); return parsed.success ? parsed.data : undefined; };
    const list = (value: unknown) => (Array.isArray(value) ? value : []);
    const strings = (value: unknown) => list(value).filter((entry): entry is string => typeof entry === 'string' && entry.trim().length > 0);
    const moveIds = new Set<string>(), modes: Record<string, string> = {};
    const named: { descriptor: ReturnType<typeof descriptor>; mode: string }[] = [
      ...list(raw.actions).map((action) => ({ descriptor: descriptor((action as { target?: unknown } | null)?.target), mode: PLAN_MODES.find((mode) => mode === (action as { mode?: unknown } | null)?.mode) ?? 'move' })),
      ...list(raw.moveTargets).map((target) => ({ descriptor: descriptor(target), mode: 'move' })),
    ];
    for (const entry of named) {
      if (!entry.descriptor) return undefined;
      const resolved = resolveTargets(ctx, [entry.descriptor]);
      if (!resolved.ok) return undefined;
      // Every resolved item records the mode its descriptor stated (review fix: a multi-item descriptor used to record none); two different modes
      // for one item become a 'conflict' that no repair can match, so such a repair is never accepted silently.
      for (const itemId of resolved.itemIds) { moveIds.add(itemId); modes[itemId] = modes[itemId] === undefined || modes[itemId] === entry.mode ? entry.mode : 'conflict'; }
    }
    for (const itemId of strings(raw.moveItemIds)) { if (!design.scene.items.some((item) => item.id === itemId)) return undefined; moveIds.add(itemId); }
    if (!moveIds.size) return undefined;
    const keepIds = new Set<string>();
    for (const keep of list(raw.keepTargets)) {
      const parsed = descriptor(keep);
      const resolved = parsed ? resolveTargets(ctx, [parsed]) : undefined;
      if (!resolved?.ok) return undefined;
      resolved.itemIds.forEach((itemId) => keepIds.add(itemId));
    }
    return { designId, designVersion: design.version, moveIds: [...moveIds], keepIds: [...keepIds], modes,
      residuals: [...strings(raw.unsupported).map((text) => residualKey('unsupported', text)), ...strings(raw.deferred).map((text) => residualKey('deferred', text)), ...strings(raw.extraConstraints).map((text) => residualKey('legacy', text))] };
  }

  /** RD-1: the whole-room card. The brief is the user's own words (server-side); the model only picks designId and closed values. */
  private async proposeRoomDesign(input: unknown, userId: string, turn?: ChatTurn): Promise<ChatDesignToolResult> {
    const fail = (error: string, extra: Record<string, unknown> = {}) => ({ content: untrustedData({ error, ...extra }), is_error: true as const });
    const parsed = roomDesignInput.safeParse(input);
    if (!parsed.success) return fail('INVALID_TOOL_INPUT', { fields: [...new Set(parsed.error.issues.map((issue) => issue.path.join('.') || '(root)'))].slice(0, 5) });
    try {
      const { designId, style, budgetMaxTry } = parsed.data;
      const { design } = await this.assertOwner(userId, designId);
      const brief = buildRoomBrief(turn?.userTexts ?? [], style, budgetMaxTry);
      if (!brief) return fail('NO_USER_TEXT', { hint: 'The conversation has no text from the user to build the room brief from. Ask the user, in one short sentence, to describe the room they want (style, what it is used for).' });
      // designVersion is informational only: FULL_ROOM runs on the scene the editor holds when the user applies the card, never on this version.
      const placement: Placement = { designId, kind: 'room_design', designVersion: design.version, brief, ...(style ? { style } : {}), ...(budgetMaxTry ? { budgetMaxTry } : {}) };
      return { content: untrustedData({ kind: 'placement', pending: true, placement,
        note: 'Pending card only: the user opens the room design review in the editor; it costs room-design credits and nothing changes until they apply the result. Word it as an offer.' }), placement };
    } catch (error) {
      if (error instanceof NotFoundException) return fail('NOT_FOUND');
      throw error;
    }
  }

  private async executeTool(name: string, input: unknown, userId?: string, interaction?: InteractionContext, turn?: ChatTurn): Promise<ChatDesignToolResult> {
    if (!userId) return { content: untrustedData({ error: 'NOT_FOUND' }), is_error: true };
    if (name === 'propose_room_design' && roomDesignEnabled()) return this.proposeRoomDesign(input, userId, turn);
    if (!Object.hasOwn(schemas, name)) return { content: untrustedData({ error: 'UNKNOWN_TOOL' }), is_error: true };
    const parsed = schemasFor(true)[name as keyof typeof schemas].safeParse(input);
    // Name the offending fields (paths only, never values) so the model can correct the call instead of repeating it.
    if (!parsed.success) return { content: untrustedData({ error: 'INVALID_TOOL_INPUT', fields: [...new Set(parsed.error.issues.map((issue) => issue.path.join('.') || '(root)'))].slice(0, 5) }), is_error: true };
    try {
      if (name === 'get_my_rooms') {
        const rooms = await this.prisma.room.findMany({
          where: { userId, deletedAt: null }, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: 20,
          select: { id: true, name: true, document: true, designs: { where: { userId, deletedAt: null }, orderBy: [{ updatedAt: 'desc' }, { id: 'desc' }], take: 20, select: { id: true } } },
        });
        let left = 20;
        const rows = [];
        for (const row of rooms.slice(0, 20)) {
          const room = RoomDocumentSchema.parse(row.document); // raw-room: a room list row (bounds, ceiling), no design picked to merge
          const bound = roomBounds(room);
          const summaries = [];
          for (const ref of row.designs.slice(0, left)) {
            try {
              const design = await this.designs.get(userId, ref.id);
              summaries.push({ designId: design.id, name: text(design.name), itemCount: design.itemCount, totalTry: design.cost.total });
            } catch (error) { if (!(error instanceof NotFoundException)) throw error; }
            left--;
          }
          rows.push({ roomId: row.id, name: text(row.name), widthM: bound?.width ?? 0, depthM: bound?.depth ?? 0, ceilingM: room.ceilingHeight, designs: summaries });
        }
        return { content: untrustedData(rows) };
      }
      if (name === 'plan_budget') {
        const value = budgetInput.parse(parsed.data);
        const categories = value.categories ?? defaults[value.roomType] ?? ['kanepe', 'berjer', 'sehpa', 'avize-sarkit', 'hali', 'perde'];
        const keys = categories.map((category) => budgetKeyOf(layerOf(category)));
        const counts = new Map(keys.map((key) => [key, keys.filter((entry) => entry === key).length]));
        const weights = keys.map((key) => DEFAULT_BUDGET_SHARE[key] / counts.get(key)!);
        const sum = weights.reduce((a, b) => a + b, 0);
        const cents = Math.round(value.budgetTry * 100);
        const exact = weights.map((weight) => cents * weight / sum);
        const shares = exact.map(Math.floor);
        let remaining = cents - shares.reduce((a, b) => a + b, 0);
        const order = exact.map((amount, index) => ({ index, fraction: amount - shares[index]! })).sort((a, b) => b.fraction - a.fraction || a.index - b.index);
        for (const row of order) { if (remaining-- <= 0) break; shares[row.index]!++; }
        const budget: BudgetSplit = { budgetTry: value.budgetTry, rows: categories.map((category, index) => ({ category, shareTry: shares[index]! / 100 })) };
        return { content: untrustedData({ kind: 'budget', ...budget }), budget };
      }
      const { designId } = designInput.parse({ designId: (parsed.data as { designId: string }).designId });
      const { design, room } = await this.assertOwner(userId, designId);
      if (name === 'propose_wall_finish') {
        const input = wallFinishInput.parse(parsed.data);
        const fail = (error: string, extra: Record<string, unknown> = {}) => ({ content: untrustedData({ error, ...extra }), is_error: true });
        const catalogue = await this.designs.catalogFor(design.scene);
        const resolved = resolveWalls({ room, items: design.scene.items, categoryOf: (item) => catalogue.dims.get(item.productId)?.categorySlug }, { selectors: input.walls, wallNumbers: input.wallNumbers });
        if (!resolved.ok) { const { ok: _ok, ...failure } = resolved; return fail(failure.error, failure); }
        const requestedHex = input.colour ? colourToHex(input.colour) : null;
        if (input.colour && !requestedHex && !input.productId) return fail('UNKNOWN_COLOUR', { hint: 'Ask the user for a hex such as #1f4d2b or a common colour name (green, blue, grey, beige ...), then call again.' });
        const paints = await this.wallPaints(input.productId);
        let paint: WallFinishPaint;
        if (input.productId) {
          const chosen = paints.find((candidate) => candidate.id === input.productId);
          if (!chosen) return fail('PRODUCT_NOT_PAINT', { hint: 'productId must be a public wall paint product. Omit it and pass colour to let the server pick the nearest paint.' });
          paint = nearestPaint(chosen.hex, [chosen]);
          if (paint.source !== 'product') paint = { source: 'product', productId: chosen.id, slug: chosen.slug, name: chosen.name, vendor: chosen.vendor, image: chosen.image, hex: chosen.hex, key: paint.key, deltaE: 0 };
        } else paint = nearestPaint(requestedHex!, paints);
        const reference = requestedHex ?? paint.hex;
        const distance = Math.round(deltaE(reference, paint.hex) * 10) / 10;
        paint = { ...paint, deltaE: distance };
        const placement: Placement = { designId, kind: 'wall_finish', walls: resolved.wallIndexes.map((index) => index + 1), allWalls: resolved.all, requestedHex, paint };
        return { content: untrustedData({ kind: 'placement', pending: true, placement, exact: distance <= EXACT_DELTA_E, match: distance <= EXACT_DELTA_E ? 'exact' : distance <= 15 ? 'close' : 'rough',
          paintSource: paint.source === 'product' ? 'catalogue_paint_product' : 'editor_library_paint',
          note: 'Pending card only: the wall changes when the user applies it in the editor. The scene has no free colour, so this is the nearest available paint (deltaE: 2 = just noticeable, 10 = clearly different shade). `match` is exact, close or rough: for a rough match tell the user plainly that the shade differs and offer to pick another.' }), placement };
      }
      if (name === 'propose_rearrange') {
        // S3.3 (AI_TOOL_RECOVERY=on): unambiguous call-shape repairs BEFORE the authoritative validation below; every one is named in `normalized`.
        const normalised = toolRecoveryEnabled() && planAdvertised() ? normalizeRearrange(rearrangeFullInput.parse(parsed.data)) : undefined;
        if (normalised?.applied.length && turn?.recovery) turn.recovery.normalized = [...normalised.applied];
        const { note: givenNote, intent, arrangeVariant, moveItemIds: namedIds, moveTargets, moveReference: singleReference, moveReferences, moveOpening, moveReferenceItemId: givenReferenceId, addProductIds, followUp, keepTargets, destination, extraConstraints: requestedExtraConstraints, actions, unsupported, deferred } = normalised ? normalised.fields : rearrangeFullInput.parse(parsed.data);
        // S1.2.1: `moveReferences` (one or two descriptors) wins over the single `moveReference`; two of them are a between request.
        const referenceList = moveReferences ?? (singleReference ? [singleReference] : []);
        const moveReference = referenceList[0];
        const fail = (error: string, extra: Record<string, unknown> = {}) => ({ content: untrustedData({ error, ...extra }), is_error: true });
        if (destination && !(namedIds || moveTargets || followUp)) return fail('DESTINATION_NEEDS_TARGETS', { hint: 'destination goes with the item(s) that move: name them in moveTargets.' });
        if (requestedExtraConstraints?.length && !(namedIds || moveTargets || followUp)) return fail('EXTRA_CONSTRAINTS_NEEDS_TARGETS', { hint: 'Name the item(s) these placement requirements apply to.' });
        if (destination && followUp) return fail('FOLLOW_UP_WITH_DESTINATION', { hint: 'followUp takes its destination from the last applied movement. For a new destination drop followUp and name the item with moveTargets (last_moved) and the reference with moveReference (last_reference).' });
        if (addProductIds?.length && !(namedIds || moveTargets || followUp)) {
          return fail('ADD_NEEDS_TARGETS', { hint: 'Use propose_placement to add products alone. For a combined change, name the existing item to move and include its move target.' });
        }
        if (!design.scene.items.length) return fail('NOTHING_TO_ARRANGE');
        const seatingIntent = seatingGroupsEnabled() ? intent : undefined;
        const refuse = ({ error, ...detail }: ResolveFailure) => fail(error, { ...detail, ...(error === 'ITEM_AMBIGUOUS' ? { hint: 'Ask the user one short question which one they mean, then call again. Do not guess.' }
          : error === 'CONTEXT_STALE' || error === 'CONTEXT_MISSING' ? { hint: 'What the user did in the editor is not reliable here. Ask the user ONE short question which item they mean (read get_my_design again), then call again with a category selector. Do not guess.' } : {}) });
        const known = (itemId: string) => design.scene.items.some((candidate) => candidate.id === itemId);
        // S1.3: the interaction context counts only for the design it was recorded for; the view checks it against the CURRENT design.
        const scopedInteraction = interaction && interaction.designId === designId ? interaction : undefined;
        const interactionView = scopedInteraction ? interactionViewOf(scopedInteraction, design.version, design.scene.items) : undefined;
        // S2.3: a coordinated multi-action request. Its own branch: every failure is a tool error (the model asks), never a legacy card.
        if ((unsupported?.length || deferred?.length) && !actions) return fail('UNSUPPORTED_NEEDS_ACTIONS', { hint: normalised ? unsupportedNeedsActionsHint({ moveTargets, destination, followUp, moveItemIds: namedIds, extraConstraints: requestedExtraConstraints, addProductIds }) : 'unsupported / deferred list what a plan card does not do and need at least one action. For a single movement put the requirement in extraConstraints; with nothing to move, tell the user in text.' });
        if (actions) {
          // S3.1 single-action rule: ONE plain move with nothing residual is the S1 path (moveTargets + destination); an action alone is a plan only when it carries
          // unsupported / deferred, a mode only plans can say (achieve, maintain) or an exchange.
          const planOnly = actions.some((action) => action.mode !== 'move' || action.destination.some((clause) => clause.kind === 'original_pose_of'));
          if (actions.length < 2 && !unsupported?.length && !deferred?.length && !planOnly) {
            return fail('SINGLE_ACTION_USE_MOVE_TARGETS', { hint: 'One plain movement is not a plan: use moveTargets (and moveReference(s), destination). actions is for 2 or more movements, or one action together with unsupported / deferred, or mode achieve / maintain, or an exchange.' });
          }
          if (namedIds || moveTargets || referenceList.length || moveOpening || givenReferenceId || followUp || destination || requestedExtraConstraints?.length || addProductIds?.length) {
            return fail('ACTIONS_EXCLUSIVE', { hint: 'actions replaces moveTargets, moveReference(s), destination, extraConstraints, followUp and addProductIds. Put each movement into its own action.' });
          }
          const card = await this.planCard({ designId, design, room, actions, unsupported, deferred, keepTargets, note: givenNote, interactionView, turn, fail, refuse });
          // S3.3 provenance: the card says which deterministic rewrites produced it (never a model or semantic correction).
          if (normalised?.applied.length && !card.is_error) return { ...card, content: untrustedData({ kind: 'placement', pending: true, placement: card.placement, normalized: normalised.applied }) };
          return card;
        }
        // S1.3 follow-up: the last APPLIED operation, checked for staleness. The hint and the default target / reference come from it only.
        let canonicalDestination: CanonicalDestination[] | undefined;
        let followTargets: string[] | undefined;
        let followReferences: string[] = [];
        let followOpenings: string[] = [];
        let extraConstraints = requestedExtraConstraints;
        if (followUp) {
          const last = scopedInteraction ? lastAppliedOperation(scopedInteraction) : undefined;
          if (!scopedInteraction || !last) return fail('NO_PREVIOUS_MOVEMENT', { hint: 'No movement was applied yet in this design (a proposed, previewed, rejected or undone one does not count). Ask the user what to move and where; do not use followUp.' });
          if (interactionView?.stale) return refuse({ error: 'CONTEXT_STALE', selector: 'followUp', reason: interactionView.stale.reason, itemId: interactionView.stale.itemId });
          followReferences = operationReferenceIds(last);
          followOpenings = canonicalOpeningIds(last.canonicalDestination ?? []);
          const gone = [...last.targetIds, ...followReferences].filter((itemId) => !known(itemId));
          if (gone.length) return fail('ITEM_NOT_FOUND', { itemIds: gone, selector: 'followUp' });
          const result = followUpDestinationOf(last, followUp.mode, followUp.amount);
          if (!result.ok) return fail(result.error, { reason: result.reason, hint: 'This kind of movement cannot be followed up. Ask the user where to move the item.' });
          // S1.4: a follow-up fills the SAME canonical structure a first-turn destination does.
          // FIX-01 Part 6: a rotate follow-up (repeat / reverse) is a destination of the executor-only kind: refused while the executor is not on.
          if (targetedExecutorMode() !== 'on' && result.destination.some((clause) => (EXECUTOR_ONLY_SLOT_KINDS as readonly string[]).includes(clause.kind) || ('openingId' in clause && clause.openingId !== undefined))) {
            return fail('DESTINATION_UNSUPPORTED', { hint: 'This kind of movement (a turn, facing, beside, against a wall) is not available right now. Tell the user in ONE short sentence; do not make a card.' });
          }
          canonicalDestination = result.destination;
          followTargets = last.targetIds;
          const residuals = [...new Set([...(last.extraConstraints ?? []), ...(requestedExtraConstraints ?? [])])];
          if (residuals.length && !ExtraConstraintsSchema.safeParse(residuals).success) return fail('FOLLOW_UP_UNSUPPORTED', { hint: 'Ask which placement constraints to keep.' });
          extraConstraints = residuals;
        }
        // With a reference descriptor the model's own reference id is only a hint; a non-item value ("other", "x") is ignored, not an error.
        const namedReferenceId = givenReferenceId && (known(givenReferenceId) || !moveReference) ? givenReferenceId : undefined;
        // The note is what the arrangement step reads ("next to the other armchair"). With a reference the server supplies it (live test: the
        // model looped on NOTE_REQUIRED); without one the model must say where, and the error tells it how.
        // S1.4: with a `destination` the structured clause is the intent; the note then only needs to be present (the user's words when known).
        const note = givenNote || (followUp ? `Follow-up of the previous movement: ${followUp.mode}.` : destination ? (turn?.userRequest?.trim().slice(0, 200) || 'Move it as specified.') : (moveReference || namedReferenceId) ? 'Move it next to the reference item.' : undefined);
        if ((namedIds || moveTargets || followUp) && !note) return fail('NOTE_REQUIRED', { hint: 'Add "note": the user\'s instruction in a few words (e.g. "into the corner by the window"), then call again.' });
        if ((moveReference || namedReferenceId || moveOpening) && !(namedIds || moveTargets || followUp)) return fail('REFERENCE_NEEDS_TARGETS');
        if (moveOpening && (moveReference || moveReferences || namedReferenceId)) return fail('OPENING_AND_ITEM_REFERENCE', { hint: 'moveOpening and moveReference(s) are alternatives: one reference per request. Use moveOpening for a door or window, moveReference for an item.' });
        if (moveOpening && targetedExecutorMode() !== 'on') return fail('DESTINATION_UNSUPPORTED', { hint: 'A door or window as the reference of a move is not available right now. Tell the user in ONE short sentence; do not make a card.' });
        if (keepTargets && !(namedIds || moveTargets || followUp)) return fail('KEEP_NEEDS_TARGETS', { hint: 'keepTargets goes with the item(s) that DO move: name them in moveTargets.' });
        // A named item must be an item of this design; never silently dropped.
        if (namedIds && !namedIds.every(known)) return fail('ITEM_NOT_FOUND');
        // S4.0: several ids WITHOUT descriptors are a group only when the user's own words say so (same rule as `all`); one id is unchanged.
        if (namedIds && namedIds.length > 1 && !moveTargets && !followUp) {
          const catalogue = await this.designs.catalogFor(design.scene);
          const failure = idsGroupFailure({ room, items: design.scene.items, categoryOf: (item) => catalogue.dims.get(item.productId)?.categorySlug }, [...new Set(namedIds)], turn?.userRequest, turn?.prior);
          if (failure) return refuse(failure);
        }
        let moveItemIds = namedIds ?? followTargets;
        let ctx: ResolveContext | undefined;
        if (moveTargets || moveReference || moveOpening || keepTargets) {
          const catalogue = await this.designs.catalogFor(design.scene);
          ctx = { room, items: design.scene.items, categoryOf: (item) => catalogue.dims.get(item.productId)?.categorySlug };
          if (interactionView) ctx.interaction = interactionView;
        }
        if (moveTargets && ctx) {
          // The server decides which item is meant; the model's own ids only survive when no descriptor was given.
          // S4.0: `all` over several items is a group request only when the user's own words say so; otherwise ITEM_AMBIGUOUS (never a guessed card).
          const resolved = resolveTargets(ctx, moveTargets, { groupCue: { userRequest: turn?.userRequest, ...(turn?.prior ? { prior: turn.prior } : {}) } });
          if (!resolved.ok) return refuse(resolved);
          if (namedIds && (namedIds.length !== resolved.itemIds.length || !namedIds.every((itemId) => resolved.itemIds.includes(itemId)))) {
            this.logger.warn({ code: 'AI_MOVE_TARGET_DISAGREE', modelIds: namedIds, resolvedIds: resolved.itemIds, descriptors: moveTargets });
          }
          moveItemIds = resolved.itemIds;
        }
        let moveReferenceItemId = namedReferenceId;
        let moveReferenceItemIds: [string, string] | undefined;
        if (referenceList.length && ctx) {
          const resolvedIds: string[] = [];
          for (const descriptor of referenceList) {
            const resolved = resolveReference(ctx, descriptor, moveItemIds ?? []);
            if (!resolved.ok) return refuse(resolved);
            resolvedIds.push(resolved.itemIds[0]!);
          }
          if (namedReferenceId && namedReferenceId !== resolvedIds[0]) {
            this.logger.warn({ code: 'AI_MOVE_REFERENCE_DISAGREE', modelId: namedReferenceId, resolvedId: resolvedIds[0], descriptor: moveReference });
          }
          // Two descriptors that name the same item are not two references: say so, never pretend (and never drop one).
          if (resolvedIds.length === 2 && resolvedIds[0] === resolvedIds[1]) return fail('REFERENCES_NOT_DISTINCT', { hint: 'The two references resolve to the same item. Describe two different items (for example by category and nearest_door / nearest_tv) or ask the user which two they mean.' });
          if (resolvedIds.length === 2) moveReferenceItemIds = [resolvedIds[0]!, resolvedIds[1]!]; else moveReferenceItemId = resolvedIds[0];
        }
        // FIX-01 Part 7: the opening descriptor, resolved on the room's WALL openings only (an interior structure opening is never a reference).
        let referenceOpeningId: string | undefined;
        if (moveOpening) {
          const catalogue = await this.designs.catalogFor(design.scene);
          const resolved = resolveOpening({ room: { ...room, structureOpenings: [] }, items: design.scene.items, categoryOf: (item) => catalogue.dims.get(item.productId)?.categorySlug, scene: design.scene },
            { kind: moveOpening.opening === 'window' ? 'WINDOW' : 'DOOR', ...(moveOpening.which ? { which: moveOpening.which } : {}), ...(moveOpening.wallNumber ? { wallNumber: moveOpening.wallNumber } : {}) });
          if (!resolved.ok) return fail(resolved.error, { ...('candidates' in resolved ? { candidates: resolved.candidates } : {}), hint: resolved.error === 'OPENING_AMBIGUOUS' ? `${resolved.hint} Ask the user ONE short question; do not guess.` : resolved.hint });
          referenceOpeningId = resolved.opening.id;
        }
        // S1.3 follow-up: same target, same reference as the last applied operation (a different one is a new request, not a follow-up).
        if (followUp && canonicalDestination) {
          const sameSet = (a: readonly string[], b: readonly string[]) => a.length === b.length && a.every((itemId) => b.includes(itemId));
          const referenceIds = moveReferenceItemIds ? [...moveReferenceItemIds] : moveReferenceItemId ? [moveReferenceItemId] : [];
          if (!moveItemIds || !sameSet(moveItemIds, followTargets ?? [])) return fail('FOLLOW_UP_MISMATCH', { expectedTargets: followTargets, hint: 'A follow-up repeats, reduces or reverses the LAST applied movement of the same item(s). For other items make a new request without followUp.' });
          if (referenceOpeningId !== undefined && !followOpenings.includes(referenceOpeningId)) return fail('FOLLOW_UP_MISMATCH', { expectedOpenings: followOpenings, hint: 'A follow-up keeps the door or window of the last applied movement. Drop moveOpening, or make it a new request without followUp.' });
          if (referenceIds.length && !sameSet(referenceIds, followReferences)) return fail('FOLLOW_UP_MISMATCH', { expectedReferences: followReferences, hint: 'A follow-up keeps the reference of the last applied movement. Drop the reference fields, or make a new request without followUp.' });
        }
        // S1.3 keepTargets: objects the user explicitly forbade moving. They must not be moved items; they become keepItemIds (locked, and the
        // brief's "don't move" statements are about them, so the moved items' own request is not read as contradictory).
        let keepItemIds: string[] | undefined;
        if (keepTargets) {
          const resolved = ctx ? resolveTargets(ctx, keepTargets) : undefined;
          if (resolved && !resolved.ok) return refuse(resolved);
          const kept = resolved?.ok ? resolved.itemIds : [];
          const overlap = kept.filter((itemId) => moveItemIds?.includes(itemId));
          if (overlap.length) return fail('KEEP_IS_MOVE_TARGET', { itemIds: overlap, hint: 'An item cannot be both moved and kept in place. If the user wants it kept, drop it from moveTargets; if they want it moved, drop it from keepTargets.' });
          keepItemIds = kept;
        }
        if ([moveReferenceItemId, ...(moveReferenceItemIds ?? [])].some((id) => id && !known(id))) return fail('ITEM_NOT_FOUND');
        if ([moveReferenceItemId, ...(moveReferenceItemIds ?? [])].some((id) => id && moveItemIds?.includes(id))) return fail('REFERENCE_IS_TARGET');
        // S1.4: the first-turn destination. The model's slots (ref1 / ref2) become the resolved reference ids; a missing slot, an inconsistent
        // clause or an item that moves is a tool error (the model asks the user), never a repair.
        if (destination && moveItemIds) {
          // FIX-01 Part 6: facing / beside / against_wall / rotate are realised only by the targeted executor.
          if (targetedExecutorMode() !== 'on' && destination.some((clause) => (EXECUTOR_ONLY_SLOT_KINDS as readonly string[]).includes(clause.kind))) {
            return fail('DESTINATION_UNSUPPORTED', { hint: 'This kind of movement (a turn, facing, beside, against a wall) is not available right now. Tell the user in ONE short sentence; do not make a card.' });
          }
          // Side / wall the user did not state are resolved HERE, deterministically, for ONE moved item (several items would need one answer each).
          let resolver: SlotResolver | undefined;
          if (destination.some((clause) => clause.kind === 'beside' || clause.kind === 'against_wall')) {
            const catalogue = await this.designs.catalogFor(design.scene);
            const slotScene = { room, items: design.scene.items, products: catalogue.dims };
            const single = moveItemIds.length === 1 ? moveItemIds[0] : undefined;
            resolver = {
              wallCount: wallsOf(room.floorPolygon).length, several: !single, count: moveItemIds.length,
              side: (referenceId, named) => (single ? resolveBesideSide(slotScene, single, referenceId, named) : undefined),
              freeSides: (referenceId) => freeBesideSides(slotScene, moveItemIds[0]!, referenceId),
              openingSide: (openingId, named) => (single ? resolveOpeningSide(slotScene, single, openingId, named) : undefined),
              wall: (which) => (single ? resolveAgainstWall(slotScene, single, which) : undefined),
            };
          }
          const built = canonicalFromSlots(destination, referenceOpeningId !== undefined ? [openingRef(referenceOpeningId)] : moveReferenceItemIds ? [...moveReferenceItemIds] : moveReferenceItemId ? [moveReferenceItemId] : [], resolver);
          if (!built.ok) return fail(built.error, { reason: built.reason, ...(built.reason.includes('use near') ? { offeredKinds: ['near'] } : {}), hint: built.error === 'DESTINATION_SLOT_UNRESOLVED'
            ? 'Name the fixed item(s) the destination refers to with moveReference (ref1) or moveReferences (ref1, ref2), or ask the user which item they mean.'
            : 'Fix the destination clauses (see the tool description) or ask the user ONE short question; do not guess. (With several items, give the side / wall number in arg explicitly, or ask.)' });
          if (positionConflict(built.destination)) return fail('CANONICAL_INVALID', { hint: 'Only ONE of in_front_of, corner, opposite, beside and against_wall can be used: each decides the exact final position. Keep the one the user asked for, or ask the user ONE short question.' });
          if (turningConflict(built.destination)) return fail('CANONICAL_INVALID', { hint: 'Only ONE of rotate, facing, against_wall and beside can be used: they all decide the final rotation of the item. Keep one, or ask the user ONE short question.' });
          if (built.destination.some((clause) => clause.kind === 'beside' && clause.side === 'both') && new Set(moveItemIds).size !== 2) {
            return fail('CANONICAL_INVALID', { hint: 'beside both ("iki yanına") puts exactly TWO items, one on each side of the reference. Name both items in moveTargets, or use left / right for one item, or ask the user ONE short question.' });
          }
          canonicalDestination = built.destination;
        }
        if (canonicalDestination?.length) {
          const refs = canonicalReferenceIds(canonicalDestination);
          const between = canonicalDestination.find((clause) => clause.kind === 'between');
          moveReferenceItemIds = between?.kind === 'between' ? [between.referenceId, between.otherReferenceId] : undefined;
          moveReferenceItemId = refs.length === 1 ? refs[0] : undefined;
        }
        // A canonical clause may only name FIXED items: not a moved one, nor one resting on a moved one (it travels with it).
        if (moveItemIds && canonicalDestination) {
          const travelling = targetedMoveIds(design.scene.items, moveItemIds) ?? new Set<string>();
          if (canonicalReferenceIds(canonicalDestination).some((itemId) => travelling.has(itemId))) return fail('REFERENCE_IS_TARGET', { hint: 'A destination cannot be relative to an item that moves. Name a different, fixed reference.' });
        }
        // S1.4 veto (deterministic, never creates movement): the user's own words against the structured clause - quantities, stop / keep cues, prohibitions.
        if (moveItemIds && canonicalDestination) {
          const veto = canonicalVeto({ userRequest: turn?.userRequest, destination: canonicalDestination, keepItemIds });
          if (veto) return fail(veto.reason, { ...(veto.detail ? { detail: veto.detail } : {}), hint: veto.reason === 'PROHIBITED_BY_USER' ? 'The user said not to move it (or not that way). Do not move it; tell them in one short sentence, or ask what they want instead.'
            : veto.reason === 'AMBIGUOUS_INSTRUCTION' ? 'Part of the request could not be applied. Ask the user ONE short question; do not guess.'
            : 'The destination does not match the number the user said. Put exactly that number in destination.distanceM (metres: 10 cm = 0.1; closer / farther / displacement take it; with followUp use moveTargets last_moved + moveReference last_reference and a destination instead), or ask the user ONE short question.' });
        }
        // FIX-01 Part 6: a card the executor would decline (extraConstraints, added products, a target it cannot move) can only end as a recovery AFTER the
        // user pressed Apply: the same eligibility question is asked here, once, and answered with no card.
        if (moveItemIds && canonicalDestination?.some((clause) => (EXECUTOR_ONLY_SLOT_KINDS as readonly string[]).includes(clause.kind) || ('openingId' in clause && clause.openingId !== undefined))) {
          const eligibility = executorEligibility({ openings: room.openings, floorPolygon: room.floorPolygon, canonicalDestination, ...(extraConstraints?.length ? { extraConstraints } : {}), moveItemIds, working: design.scene, requestedAdditions: !!addProductIds?.length });
          if (!eligibility.eligible) {
            return fail('DESTINATION_UNSUPPORTED', { reason: eligibility.reason, hint: eligibility.reason === 'EXTRA_CONSTRAINTS' || eligibility.reason === 'REQUESTED_ADDITIONS'
              ? 'A turn / facing / beside / against-wall request cannot carry extraConstraints or added products. Make it a request of its own, or tell the user in ONE short sentence what you cannot do together; do not make a card.'
              : 'This item cannot be turned or placed that way right now (it is attached to something or part of a group). Tell the user in ONE short sentence; do not make a card.' });
          }
        }
        // FIX-01 R9: a numeric displacement further than the item can reach inside the room in ANY direction never becomes a card (it could only end as
        // LAYOUT_INTENT_INFEASIBLE after the user clicked). No heading is needed: the bound is the farthest floor corner minus the item's smaller half-extent.
        if (moveItemIds && canonicalDestination?.length && !followUp) {
          const asked = canonicalDestination.flatMap((clause) => (clause.kind === 'displacement' && clause.distanceM !== undefined ? [clause.distanceM] : []));
          if (asked.length) {
            const catalogue = await this.designs.catalogFor(design.scene);
            const reach = Math.min(...moveItemIds.map((itemId) => {
              const placed = design.scene.items.find((candidate) => candidate.id === itemId);
              return placed ? maxReachM(room, placed, itemDims(placed, catalogue.dims)) : Infinity;
            }));
            if (Math.max(...asked) > reach + 1e-9) {
              const feasible = Math.max(0, Math.floor(reach * 10) / 10);
              return fail('DESTINATION_INFEASIBLE', { maxFeasibleM: feasible, hint: `The room is too small for that distance: the item can move at most about ${feasible.toFixed(1)} m in any direction. Tell the user in ONE short sentence (or ask for a shorter distance); do not make a card.` });
            }
          }
        }
        // FIX-02 (live run 3, A2 / B8): one moved item, and every viewing pose opposite the reference / every flush pose along the wall is blocked by other furniture:
        // say so (no card that could only end unresolved).
        if (moveItemIds?.length === 1 && canonicalDestination?.some((clause) => clause.kind === 'opposite' || clause.kind === 'against_wall')) {
          const catalogue = await this.designs.catalogFor(design.scene);
          const slotScene = { room, items: design.scene.items, products: catalogue.dims };
          for (const clause of canonicalDestination) {
            const blockers = clause.kind === 'opposite' ? oppositeBlockedBy(slotScene, moveItemIds[0]!, clause.referenceId)
              : clause.kind === 'against_wall' ? wallBlockedBy(slotScene, moveItemIds[0]!, clause.wallIndex) : undefined;
            if (blockers?.length) {
              const names = [...new Set(blockers.map((id) => catalogue.dims.get(design.scene.items.find((item) => item.id === id)?.productId ?? '')?.categorySlug ?? id))].join(', ');
              return fail('DESTINATION_INFEASIBLE', { reason: 'OCCUPIED', occupiedBy: names, hint: `That place is already taken by ${names}: there is no free spot for the item there. Tell the user in ONE short sentence what is in the way and offer another place (near / beside / a different wall); do not make a card.` });
            }
          }
        }
        // FIX-02 (C2): "50 cm toward / away from X" lands the item on ONE exact spot; when other furniture stands there the card could only end unresolved.
        if (moveItemIds?.length === 1 && targetedExecutorMode() === 'on' && canonicalDestination?.some((clause) => clause.kind === 'displacement' && (clause.direction === 'toward' || clause.direction === 'away') && clause.distanceM !== undefined)) {
          const catalogue = await this.designs.catalogFor(design.scene);
          const slotScene = { room, items: design.scene.items, products: catalogue.dims };
          const mover = design.scene.items.find((item) => item.id === moveItemIds[0]);
          for (const clause of canonicalDestination) {
            if (clause.kind !== 'displacement' || !mover || clause.distanceM === undefined || (clause.direction !== 'toward' && clause.direction !== 'away')) continue;
            const aim = clause.openingId !== undefined ? openingGeo(room, clause.openingId)?.centre
              : clause.referenceId !== undefined ? (() => { const ref = design.scene.items.find((item) => item.id === clause.referenceId); return ref ? [ref.position.x, ref.position.z] as [number, number] : undefined; })() : undefined;
            if (!aim) continue;
            const dx = aim[0] - mover.position.x, dz = aim[1] - mover.position.z, length = Math.hypot(dx, dz);
            if (length < 1e-6) continue;
            const sign = clause.direction === 'toward' ? 1 : -1;
            // the exact spot, and the spots within the executor's distance tolerance and a small sideways slack: refuse only when ALL of them are blocked
            const ux = sign * dx / length, uz = sign * dz / length, tolerance = Math.min(0.015, clause.distanceM / 4);
            const spots = [-tolerance, 0, tolerance].flatMap((delta) => [-0.015, 0, 0.015].map((side) => ({ offset: [ux * (clause.distanceM! + delta) - uz * side, uz * (clause.distanceM! + delta) + ux * side] as [number, number], rotation: 0 })));
            const blockers = blockedPoses(slotScene, mover.id, spots);
            if (blockers?.length) {
              const names = [...new Set(blockers.map((id) => catalogue.dims.get(design.scene.items.find((item) => item.id === id)?.productId ?? '')?.categorySlug ?? id))].join(', ');
              return fail('DESTINATION_INFEASIBLE', { reason: 'OCCUPIED', occupiedBy: names, hint: `Moving ${Math.round(clause.distanceM * 100)} cm that way would put the item into ${names}. Tell the user in ONE short sentence and offer a shorter distance or another direction; do not make a card.` });
            }
          }
        }
        // FIX-02: away_from_wall needs a wall right behind the item (within 0.5 m); otherwise it is "farther from the nearest wall" territory.
        if (moveItemIds && canonicalDestination?.some((clause) => clause.kind === 'away_from_wall')) {
          const catalogue = await this.designs.catalogFor(design.scene);
          for (const itemId of moveItemIds) {
            const placed = design.scene.items.find((item) => item.id === itemId), dims = placed && itemDims(placed, catalogue.dims);
            if (placed && dims && wallBehindGapM(room.floorPolygon, placed, dims, placedItemRotationY(placed, room.floorPolygon)) > 0.5) {
              return fail('DESTINATION_INVALID', { reason: 'no wall behind it', hint: 'The item does not stand against a wall (nothing within 0.5 m behind it), so "away from the wall" has no meaning here. Ask the user ONE short question, or use farther from the nearest wall / a displacement with a direction the user named; do not guess.' });
            }
          }
        }
        // FIX-01 live run 2 (H2): "önüne" a DOOR is never possible (it blocks the passage) and a TALL item in front of a WINDOW would block the glass: no card.
        if (moveItemIds && canonicalDestination?.some((clause) => clause.kind === 'in_front_of' && clause.openingId !== undefined)) {
          const catalogue = await this.designs.catalogFor(design.scene);
          for (const clause of canonicalDestination) {
            if (clause.kind !== 'in_front_of' || clause.openingId === undefined) continue;
            const geo = openingGeo(room, clause.openingId);
            if (!geo) continue;
            const tall = geo.type === 'WINDOW' && moveItemIds.some((itemId) => {
              const placed = design.scene.items.find((candidate) => candidate.id === itemId), dims = placed && itemDims(placed, catalogue.dims);
              return !!placed && !!dims && reachesSill(placed, dims, geo);
            });
            if (geo.type !== 'WINDOW' || tall) return fail('DESTINATION_INFEASIBLE', { hint: geo.type !== 'WINDOW'
              ? 'Nothing stands in front of a door: it must stay clear. Tell the user in ONE short sentence and offer near / beside the door instead; do not make a card.'
              : 'That item is taller than the window sill, so standing in front of the window would block it. Tell the user in ONE short sentence and offer beside / next to the window instead; do not make a card.' });
          }
        }
        // FIX-01 Part 9: "karşısına" needs the room to hold the minimum viewing gap in front of the reference; otherwise it could only end unresolved after the click.
        if (moveItemIds && canonicalDestination?.some((clause) => clause.kind === 'opposite')) {
          const catalogue = await this.designs.catalogFor(design.scene);
          for (const clause of canonicalDestination) {
            if (clause.kind !== 'opposite') continue;
            const reference = design.scene.items.find((candidate) => candidate.id === clause.referenceId);
            const referenceDims = reference && itemDims(reference, catalogue.dims);
            if (!reference || !referenceDims) continue;
            const rotation = placedItemRotationY(reference, room.floorPolygon);
            const tooTight = moveItemIds.some((itemId) => {
              const placed = design.scene.items.find((candidate) => candidate.id === itemId), dims = placed && itemDims(placed, catalogue.dims);
              return dims ? !oppositeFeasible(room.floorPolygon, reference, referenceDims, dims.depth, rotation) : false;
            });
            if (tooTight) return fail('DESTINATION_INFEASIBLE', { hint: 'There is not enough free room in front of that item to stand opposite it at a comfortable distance (at least 1.5 m clear plus the item\'s own depth). Tell the user in ONE short sentence and offer a closer position (near / in_front_of) instead; do not make a card.' });
          }
        }
        // FIX-01 Part 8: a residual free-text phrase (extraConstraints) is NEVER verified by the server: every one ends the legacy card as
        // UNVERIFIED_REQUIREMENTS with the scene reverted. So it never becomes a card of its own. Without a structured part the server can execute the
        // request is refused; with one, and only with the plan executor on, the card is a PLAN whose `unsupported` names the phrases (partial, approve /
        // reject, the structured part executes). Anything else is refused. (Evidence A2, A4, A6, A10, B9, C8, D1.)
        let residualPlan: PlanProposal | undefined;
        if (moveItemIds && extraConstraints?.length) {
          const phrases = extraConstraints;
          const supported = targetedExecutorMode() === 'on'
            ? 'near / closer / farther / distance / displacement / between {ref}, facing {ref}, beside {ref or window/door}, against_wall, rotate, and a window or door as the reference (moveOpening)'
            : 'near / closer / farther / distance / displacement / between {ref} (an item as the reference)';
          const refuseResidual = (why: string) => fail('DESTINATION_UNSUPPORTED', { reason: 'EXTRA_CONSTRAINTS_UNVERIFIED', unsupportedPhrases: phrases, hint: `${why} Do not make a card that silently moves nothing. Either re-express the request with a supported destination kind (${supported}) and drop extraConstraints (re-express only if a phrase means exactly that kind; never approximate or substitute a different request), or tell the user in ONE short sentence what you cannot do (${phrases.join('; ')}) and offer the closest supported move.` });
          const planKinds = !!canonicalDestination?.length && canonicalDestination.every((clause) => !(EXECUTOR_ONLY_SLOT_KINDS as readonly string[]).includes(clause.kind) && !('openingId' in clause && clause.openingId !== undefined));
          if (!canonicalDestination?.length) return refuseResidual('These phrases cannot be verified and there is no structured destination to execute.');
          if (!(actionPlanMode() === 'on' && targetedMoveEnabled() && planKinds && !followUp && !addProductIds?.length && !arrangeVariant && !seatingIntent && turn?.userRequest?.trim())) {
            return refuseResidual('These phrases cannot be verified, and this request cannot carry them as an honest partial right now.');
          }
          const carried = targetedMoveIds(design.scene.items, moveItemIds) ?? new Set<string>();
          const byId = new Map(design.scene.items.map((item) => [item.id, item]));
          const carriedBy = (id: string) => { for (let parent = byId.get(id)?.slot?.hostItemId ?? byId.get(id)?.parentItemId, hops = 0; parent && hops < 32; parent = byId.get(parent)?.slot?.hostItemId ?? byId.get(parent)?.parentItemId, hops++) if (moveItemIds.includes(parent)) return true; return false; };
          const planTargets = moveItemIds.filter((id) => !carriedBy(id));
          const grouped = design.scene.items.some((item) => carried.has(item.id) && item.compositionId !== undefined) || !planTargets.length ? undefined
            : legacyGroupToPlan({ designId, designVersion: design.version, userRequest: turn.userRequest.trim(), ...(turn.source ? { source: { conversationId: turn.source.conversationId, messageId: turn.source.messageId } } : {}),
              targetIds: planTargets, destination: canonicalDestination as SpatialDestination[], keepItemIds, unsupported: phrases });
          if (!grouped) return refuseResidual('These phrases cannot be verified and the movement cannot be carried as one plan (a grouped or attached item).');
          const veto = vetoOfProposal(grouped);
          if (veto) return fail(veto.reason, { ...(veto.detail ? { detail: veto.detail } : {}), hint: 'Part of the request could not be applied (the user\'s own words contradict it). Ask the user ONE short question; do not guess.' });
          residualPlan = grouped;
        }
        if (residualPlan) {
          if (turn?.recovery) turn.recovery.normalized = [...new Set([...(turn.recovery.normalized ?? []), 'RESIDUAL_TO_PLAN_UNSUPPORTED'])];
          const residualPlacement: Placement = { designId, kind: 'rearrange', designVersion: design.version, products: [], note: note ?? residualPlan.userRequest.slice(0, 200), planProposal: residualPlan };
          return { content: untrustedData({ kind: 'placement', pending: true, placement: residualPlacement, normalized: ['RESIDUAL_TO_PLAN_UNSUPPORTED'],
            notVerified: residualPlan.unsupported,
            instruction: 'Tell the user in ONE short sentence which part the card applies (the movement) and which part is NOT verified (the notVerified phrases): they approve knowing that.' }), placement: residualPlacement };
        }
        // A between request needs two references. With fewer the server cannot know the second: ask, never guess (live baseline 2026-12-04: the second reference was dropped).
        // S1.4: not asked of a request that carries a `destination` (its between clause already needs both slots).
        if (moveItemIds && !followUp && !destination && betweenBrief(note ?? '') && !moveReferenceItemIds) {
          return fail('BETWEEN_NEEDS_TWO_REFERENCES', { hint: 'The request puts the item BETWEEN two items but only one reference was given. Call again with moveReferences, a list of exactly two {category, selector} (the two items named), or ask the user which two items they mean.' });
        }
        // S4.0: a legacy movement of SEVERAL resolved items with one structured destination is the authoritative plan (one action per item, the same
        // destination), so it is verified, measured and sealed like any plan card. Only with AI_ACTION_PLAN_EXECUTOR=on (in `shadow` a plan has no applicable
        // scene, and with the flag off the plan path does not exist: those keep the legacy card). Anything the plan cannot carry stays legacy, unchanged.
        if (actionPlanMode() === 'on' && targetedMoveEnabled() && moveItemIds && moveItemIds.length >= 2 && canonicalDestination?.length && canonicalDestination.every((clause) => !(EXECUTOR_ONLY_SLOT_KINDS as readonly string[]).includes(clause.kind)) && !followUp && !addProductIds?.length
          && !extraConstraints?.length && !arrangeVariant && !seatingIntent && turn?.userRequest?.trim()) {
          const carried = targetedMoveIds(design.scene.items, moveItemIds) ?? new Set<string>();
          // L1: a target that rests on (is carried by) another target is not a second action: it travels with its parent. Left with fewer than two, stay legacy.
          const byId = new Map(design.scene.items.map((item) => [item.id, item]));
          const carriedBy = (id: string) => { for (let parent = byId.get(id)?.slot?.hostItemId ?? byId.get(id)?.parentItemId, hops = 0; parent && hops < 32; parent = byId.get(parent)?.slot?.hostItemId ?? byId.get(parent)?.parentItemId, hops++) if (moveItemIds.includes(parent)) return true; return false; };
          const planTargets = moveItemIds.filter((id) => !carriedBy(id));
          const grouped = design.scene.items.some((item) => carried.has(item.id) && item.compositionId !== undefined) ? undefined
            : planTargets.length < 2 ? undefined : legacyGroupToPlan({ designId, designVersion: design.version, userRequest: turn.userRequest.trim(), ...(turn.source ? { source: { conversationId: turn.source.conversationId, messageId: turn.source.messageId } } : {}),
              targetIds: planTargets, destination: canonicalDestination as SpatialDestination[], keepItemIds });
          if (grouped) {
            const veto = vetoOfProposal(grouped);
            if (veto) return fail(veto.reason, { ...(veto.detail ? { detail: veto.detail } : {}), hint: 'Part of the request could not be applied (the user\'s own words contradict it). Ask the user ONE short question; do not guess.' });
            if (turn.recovery) turn.recovery.normalized = [...new Set([...(turn.recovery.normalized ?? []), 'LEGACY_GROUP_TO_ACTIONS'])];
            const groupPlacement: Placement = { designId, kind: 'rearrange', designVersion: design.version, products: [], note: note ?? grouped.userRequest.slice(0, 200), planProposal: grouped };
            return { content: untrustedData({ kind: 'placement', pending: true, placement: groupPlacement, normalized: ['LEGACY_GROUP_TO_ACTIONS'] }), placement: groupPlacement };
          }
        }
        const details = await Promise.all([...new Set(addProductIds)].map((productId) => this.products.detailForAiById(productId)));
        const asOpening = details.find((product) => product.opening);
        if (asOpening) return openingAsItem(asOpening.id);
        const products = details.map((product) => productCardWithQuantity(product, addProductIds ?? []));
        const placement: Placement = { designId, kind: 'rearrange', products, ...(arrangeVariant ? { arrangeVariant } : {}), ...(note ? { note } : {}), ...(seatingIntent ? { seatingIntent } : {}), ...(moveItemIds ? { moveItemIds, designVersion: design.version } : {}), ...(moveItemIds && moveReferenceItemIds ? { moveReferenceItemIds } : moveItemIds && moveReferenceItemId ? { moveReferenceItemId } : {}),
          ...(moveItemIds && canonicalDestination?.length ? { canonicalDestination } : {}), ...(moveItemIds && turn?.userRequest ? { userRequest: turn.userRequest } : {}),
          ...(moveItemIds && extraConstraints?.length ? { extraConstraints } : {}), ...(moveItemIds && keepItemIds?.length ? { keepItemIds } : {}) };
        return { content: untrustedData({ kind: 'placement', pending: true, placement }), placement };
      }
      if (name === 'propose_remove') {
        const input = removeInput.parse(parsed.data);
        const fail = (error: string, extra: Record<string, unknown> = {}) => ({ content: untrustedData({ error, ...extra }), is_error: true });
        if (!design.scene.items.length) return fail('NOTHING_TO_REMOVE');
        const catalogue = await this.designs.catalogFor(design.scene);
        const resolved = resolveRemoval({ room, items: design.scene.items, categoryOf: (item) => catalogue.dims.get(item.productId)?.categorySlug }, { itemIds: input.itemIds, targets: input.targets });
        if (!resolved.ok) {
          const { ok: _ok, ...failure } = resolved;
          return fail(failure.error, { ...failure, ...(failure.error === 'ITEM_AMBIGUOUS' ? { hint: 'Ask the user one short question which one they mean, then call again. Do not guess.' }
            : failure.error === 'ITEM_IN_MODULAR_GROUP' ? { hint: 'This is part of a modular sofa group: tell the user to remove it in the editor ("Modülü çıkar" or "Kanepeyi sil").' } : {}) });
        }
        const byId = new Map(design.scene.items.map((item) => [item.id, item]));
        const roots = resolved.itemIds.map((itemId) => byId.get(itemId)!);
        const children = restingOn(design.scene.items, resolved.itemIds);
        const gone = new Set([...roots, ...children].map((item) => item.id));
        // What the design costs without them, by the shared cost rule (both sums the same way, so only the removed lines differ).
        const costOf = (items: typeof design.scene.items) => summarizeCost({ ...design.scene, items }, catalogue.priced, room, undefined, catalogue.dims, { runLines: false });
        const before = costOf(design.scene.items);
        const after = costOf(design.scene.items.filter((item) => !gone.has(item.id)));
        const saving = round(before.total - after.total, 2);
        const images = new Map<string, string>();
        try {
          const rows = await this.prisma.product.findMany({ where: { id: { in: [...new Set([...gone].map((itemId) => byId.get(itemId)!.productId))] } }, select: { id: true, images: { orderBy: { sortOrder: 'asc' }, take: 1, select: { url: true } } } });
          for (const row of rows) if (row.images[0]?.url) images.set(row.id, row.images[0].url);
        } catch { /* a card without pictures is still correct */ }
        const card = (item: (typeof roots)[number]): RemoveItemCard => {
          const line = before.lines.find((candidate) => candidate.itemId === item.id);
          return { itemId: item.id, name: text(catalogue.priced.get(item.productId)?.name ?? (isExternalItem(item) ? EXTERNAL_ITEM_NAME : 'Unavailable product')), image: images.get(item.productId) ?? null, ...(line ? { price: line.unitPrice } : {}) };
        };
        const placement: Placement = { designId, kind: 'remove', items: roots.map(card), ...(children.length ? { alsoRemoved: children.slice(0, 40).map(card) } : {}),
          ...(saving > 0 ? { saving, currency: before.currency } : {}) };
        return { content: untrustedData({ kind: 'placement', pending: true, placement,
          note: 'Pending card only: nothing is removed until the user presses the button in the editor, so word it as an offer. Say which items go' + (children.length ? ' and that alsoRemoved items resting on them go too.' : '.') }), placement };
      }
      if (name === 'propose_replace') {
        const { itemId, productId } = replaceInput.parse(parsed.data);
        const item = design.scene.items.find((candidate) => candidate.id === itemId);
        if (!item) return { content: untrustedData({ error: 'NOT_FOUND' }), is_error: true };
        const product = await this.products.detailForAiById(productId);
        if (product.opening) return openingAsItem(productId);
        // A bundle expands into independent items, so it cannot replace one item. Require current validated geometry;
        // the confirmed editor replacement still checks anchor, group and collision constraints.
        if (product.kind !== 'OBJECT' || product.isBundle || !product.currentValidatedAsset || !product.asset?.glbUrl || !isValidSize(product))
          return { content: untrustedData({ error: 'PRODUCT_NOT_PLACEABLE' }), is_error: true };
        const catalogue = await this.designs.catalogFor(design.scene);
        const itemName = catalogue.priced.get(item.productId)?.name ?? (isExternalItem(item) ? EXTERNAL_ITEM_NAME : undefined);
        // What the item is today: its priced line (list price plus its variant, by the shared cost rule) and size, so the card can show the price and size change.
        const line = summarizeCost({ ...design.scene, items: [item] }, catalogue.priced, undefined, undefined, catalogue.dims, { runLines: false }).lines.find((candidate) => candidate.itemId === itemId);
        const currentDims = catalogue.dims.get(item.productId);
        const currentCurrency = catalogue.priced.get(item.productId)?.currency;
        const current: ReplaceCurrent = { ...(line ? { price: line.unitPrice, ...(currentCurrency ? { currency: currentCurrency } : {}) } : {}),
          ...(currentDims && [currentDims.width, currentDims.depth, currentDims.height].every((n) => Number.isFinite(n) && n > 0) ? { dimsCm: { width: round(currentDims.width * 100), depth: round(currentDims.depth * 100), height: round(currentDims.height * 100) } } : {}) };
        const placement: Placement = { designId, kind: 'replace', itemId, product: productCard(product), ...(itemName ? { itemName: text(itemName) } : {}), ...(Object.keys(current).length ? { current } : {}) };
        return { content: untrustedData({ kind: 'placement', pending: true, placement }), placement };
      }
      if (name === 'propose_opening_product') {
        const input = openingProductInput.parse(parsed.data);
        const fail = (error: string, extra: Record<string, unknown> = {}) => ({ content: untrustedData({ error, ...extra }), is_error: true });
        const product = await this.products.detailForAiById(input.productId).catch((error: unknown) => { if (error instanceof NotFoundException) return null; throw error; });
        if (!product) return fail('PRODUCT_NOT_FOUND');
        if (!product.opening) return fail('NOT_AN_OPENING_PRODUCT', { hint: 'productId must be a door or window product (search_products rows carry an opening spec). Furniture and curtains use propose_placement.' });
        if (product.kind !== 'OBJECT' || !product.currentValidatedAsset || !product.asset?.glbUrl || !isValidSize(product)) return fail('PRODUCT_NOT_PLACEABLE');
        const catalogue = await this.designs.catalogFor(design.scene);
        const resolved = resolveOpening({ room, items: design.scene.items, categoryOf: (item) => catalogue.dims.get(item.productId)?.categorySlug, scene: design.scene },
          { openingId: input.openingId, kind: input.kind ?? product.opening.openingType, which: input.which, wallNumber: input.wallNumber });
        if (!resolved.ok) { const { ok: _ok, ...failure } = resolved; return fail(failure.error, failure); }
        const opening = resolved.opening;
        const report = fitReport(product.opening as OpeningSpecRow, product, opening, room);
        if (report.verdict === 'wrong_type') return fail('OPENING_TYPE_MISMATCH', { productType: product.opening.openingType, openingType: opening.type, hint: opening.type === 'OPENING' ? 'A plain wall opening has no door or window to replace.' : `A ${product.opening.openingType.toLowerCase()} product cannot go into a ${opening.type.toLowerCase()} opening.` });
        if (report.verdict === 'blocked') return fail('OPENING_FIT_BLOCKED', { reason: report.blocked, hint: 'This product cannot be fitted into that opening (it would not fit the wall or ceiling, or overlaps a neighbour). Offer a smaller one from search_products with designId and openingId.' });
        const current = openingProductRefs(design.scene, room).find((ref) => ref.openingId === opening.id);
        if (current?.productId === product.id && report.state === 'EXACT') return fail('ALREADY_FITTED', { hint: 'That product is already fitted in this opening.' });
        const currentName = current ? catalogue.priced.get(current.productId)?.name : undefined;
        const placement: Placement = { designId, kind: 'opening_product', opening: { id: opening.id, type: opening.type as 'DOOR' | 'WINDOW', wallNumber: isInterior(opening) ? null : opening.wallIndex + 1,
          widthCm: round(opening.width * 100), heightCm: round(opening.height * 100), sillCm: round(opening.sillHeight * 100) },
          product: productCard(product), fit: report.verdict === 'fits' ? 'fits' : 'resize', ...(report.resizeToCm ? { resizeTo: report.resizeToCm } : {}),
          ...(report.sillKeptCm !== undefined ? { sillKeptCm: report.sillKeptCm } : {}), ...(report.sillSetCm !== undefined ? { sillSetCm: report.sillSetCm } : {}), ...(currentName ? { replaces: text(currentName) } : {}) };
        return { content: untrustedData({ kind: 'placement', pending: true, placement, fit: report.verdict,
          note: 'Pending card only: the door/window changes when the user applies it in the editor. ' + (report.resizeToCm ? 'The opening will be resized to the product size, so tell the user. ' : 'It fits the opening as it is. ')
            + (report.sillKeptCm !== undefined ? 'The window keeps the opening\'s sill height. ' : report.sillSetCm !== undefined ? 'The door sets the sill to the product value. ' : '') + 'Undo takes the product back, not a changed opening size.' }), placement };
      }
      if (name === 'propose_placement') {
        const { productIds, note: placementNote } = placementInput.parse(parsed.data);
        const distinct = [...new Set(productIds)];
        const details = await Promise.all(distinct.map((productId) => this.products.detailForAiById(productId)));
        const asOpening = details.find((product) => product.opening);
        if (asOpening) return openingAsItem(asOpening.id);
        const placement: Placement = { designId, kind: 'place', ...(placementNote ? { note: placementNote } : {}), products: details.map((product) => productCardWithQuantity(product, productIds)) };
        const curtains = details.filter((product) => product.categorySlug === 'perde');
        if (!curtains.length) return { content: untrustedData({ kind: 'placement', pending: true, placement }), placement };
        // Curtains hang on windows by the proposal code, not by this tool: tell the model which windows take them and the width rule.
        const catalogue = await this.designs.catalogFor(design.scene);
        const layers = Boolean(this.config?.get('CURTAIN_LAYERS_ENABLED'));
        const widthOf = (productId: string) => { const dims = catalogue.dims.get(productId); return dims?.categorySlug === 'perde' ? dims.width : null; };
        const curtained = curtainedWindowIds(room, design.scene, widthOf, layers);
        const advice = curtains.map((product) => ({ productId: product.id, widthCm: round(product.width * 100), windows: curtainAdvice(room, design.scene, product.width, curtained) }));
        if (!advice[0]!.windows.length) return { content: untrustedData({ error: 'NO_WINDOW', hint: 'The room has no window on an outer wall, so a curtain has nowhere to hang. Tell the user.' }), is_error: true };
        if (advice[0]!.windows.every((window) => window.hasCurtain))
          return { content: untrustedData({ error: 'WINDOWS_ALREADY_CURTAINED', ...(layers ? {} : { layeredCurtains: 'CURTAIN_LAYERS_ENABLED is off, so a second layer (tül plus fon) on a window cannot be added.' }), hint: 'Every window already has a curtain. To swap one, use propose_replace with that curtain itemId from get_my_design; say plainly that adding a second layer needs the layered-curtains feature when it is off.' }), is_error: true };
        return { content: untrustedData({ kind: 'placement', pending: true, placement, curtains: advice, layeredCurtains: layers ? 'on' : 'off',
          note: 'Pending card only. The server hangs a curtain centred on a free window (largest first); it cannot be aimed at one window from chat. verdict: FITS, WIDER_THAN_RAIL (still centred), NARROW (leaves the glass bare at the sides: say so), WALL_TOO_SHORT. A window with hasCurtain true is skipped; a second layer on it needs CURTAIN_LAYERS_ENABLED (currently ' + (layers ? 'on' : 'off') + ').' }), placement };
      }
      const catalogue = await this.designs.catalogFor(design.scene);
      if (name === 'get_my_design') {
        const bound = roomBounds(room);
        // Targeted move (flag on): where each item stands (room metres, rotation in degrees, parent for items resting on another) and how
        // far it is from the nearest door, so the model can tell "the armchair near the door" from "the other armchair".
        const layout = targetedMoveEnabled();
        const doors = layout ? doorCentres(room) : [];
        const describeItem = (item: SceneDocument['items'][number]) => {
          const dims = catalogue.dims.get(item.productId);
          const where = layout ? { atM: { x: round(item.position.x), z: round(item.position.z) }, rotDeg: Math.round((item.rotationY * 180) / Math.PI), ...(item.parentItemId ? { parentItemId: item.parentItemId } : {}),
            ...(doors.length ? { nearestDoorM: nearestDoorM(item, doors) } : {}) } : {};
          return { itemId: item.id, productId: item.productId, name: text(catalogue.priced.get(item.productId)?.name ?? (isExternalItem(item) ? EXTERNAL_ITEM_NAME : 'Unavailable product')), category: text(dims?.categorySlug ?? 'unknown'),
            dimsCm: dims ? { width: dims.width * 100, depth: dims.depth * 100, height: dims.height * 100 } : null, ...where };
        };
        const items = design.scene.items.slice(0, 40).map(describeItem);
        return { content: untrustedData({ designId, ...(turn?.semanticRead ? { designVersion: design.version } : {}), name: text(design.name), widthM: bound?.width ?? 0, depthM: bound?.depth ?? 0, ceilingM: room.ceilingHeight,
          openingsCount: roomOpenings(room).length, openings: listOpenings(room, design.scene, (productId) => catalogue.priced.get(productId)?.name), ...(doors.length ? { doorsM: doors.map((door) => ({ x: round(door.x), z: round(door.z) })) } : {}),
          items, itemCount: design.itemCount, totalTry: design.cost.total,
          // S1.3: what the user selected and which movements they applied (the previous movement) or left open; no extra model call.
          ...(layout && interaction && interaction.designId === designId ? { interaction: interactionDigest(interaction, design.version, design.scene.items, (itemId) => {
            const found = design.scene.items.find((candidate) => candidate.id === itemId);
            if (!found) return undefined;
            const { name, category } = describeItem(found);
            return { itemId, name, category };
          }) } : {}) }) };
      }
      const { productId } = fitInput.parse(parsed.data);
      const product = await this.products.detailForAiById(productId);
      const size = { width: product.width, depth: product.depth, height: product.height };
      const reasons: string[] = [];
      const inRoom = isValidSize(size) ? roomFit(size, room) : undefined;
      // What hangs on a wall is parallel to it, so an angled place is no place.
      const angled = inRoom === 'ANGLED' && product.anchorType !== 'WALL';
      if (!inRoom) reasons.push('UNKNOWN_DIMENSIONS');
      else if (inRoom === 'UNKNOWN') reasons.push('ROOM_SHAPE_UNCERTAIN');
      else if (inRoom !== 'STRAIGHT' && !angled) reasons.push('ROOM_TOO_SMALL');
      const floorItems = design.scene.items.filter((item) => item.anchor === 'FLOOR' && !item.parentItemId);
      const occupiedItems = floorItems.reduce((sum, item) => { const dims = catalogue.dims.get(item.productId); return sum + (dims ? dims.width * dims.depth : 0); }, 0);
      if (floorItems.some((item) => !catalogue.dims.has(item.productId))) reasons.push('UNKNOWN_DIMENSIONS');
      const occupiedCaptured = room.capturedObjects.filter((item) => item.visible && effectiveAnchor(item) === 'FLOOR').reduce((sum, item) => sum + item.width * item.depth, 0);
      const free = Math.max(0, floorArea(room) - occupiedItems - occupiedCaptured);
      if (product.anchorType === 'FLOOR') {
        if (size.width * size.depth > free + 1e-6) reasons.push('INSUFFICIENT_FREE_FLOOR');
        else if (size.width * size.depth + 0.6 * Math.max(size.width, size.depth) > free + 1e-6) reasons.push('WALKWAY_TIGHT');
      }
      const doors = roomOpenings(room).filter((opening) => opening.type === 'DOOR' || opening.type === 'OPENING');
      if (doors.length && doors.every((door) => Math.min(size.width, size.depth) > door.width + 1e-6)) reasons.push('DOOR_TOO_NARROW');
      const fit: Fit = { designId, productId, fits: reasons.length === 0, reasons: [...new Set(reasons), ...(angled ? ['ONLY_AT_AN_ANGLE'] : []), 'ROUGH_CHECK_ONLY'] };
      const hint = inRoom === 'UNKNOWN' ? 'The room is not a rectangle and no certain place was found: say that it is not certain, neither that it fits nor that it does not.'
        : angled ? 'It fits only turned away from the walls, not along a wall: say so.' : undefined;
      return { content: untrustedData({ kind: 'fit', ...fit, ...(hint ? { hint } : {}) }), fit };
    } catch (error) {
      return { content: untrustedData({ error: error instanceof NotFoundException ? 'NOT_FOUND' : 'DESIGN_UNAVAILABLE' }), is_error: true };
    }
  }
}
