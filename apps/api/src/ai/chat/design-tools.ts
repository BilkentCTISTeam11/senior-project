import type { Tool } from '@anthropic-ai/sdk/resources/messages';
import { floorArea, roomOpenings } from '@keyif/scene-engine';
import { effectiveAnchor, RoomDocumentSchema } from '@keyif/scene-schema';
import { Injectable, Logger, NotFoundException } from '@nestjs/common';
import { z } from 'zod';
import { ProductsService } from '../../catalog/products.service';
import { PrismaService } from '../../prisma/prisma.service';
import { DesignsService } from '../../rooms/designs.service';
import { fitsRoomAndMax, isValidSize, roomBounds } from '../candidate-fit';
import { providerSchema } from '../provider-schema';
import { budgetKeyOf, CATEGORY_SLUGS, DEFAULT_BUDGET_SHARE, layerOf, ROOM_TYPES } from '../propose/vocabulary';
import type { BudgetSplit, Fit, Placement, ProductCard } from './chat.events';
import { seatingGroupsEnabled } from '../propose/seating-group';
import { doorCentres, nearestDoorM, REFERENCE_SELECTORS, resolveReference, resolveTargets, TARGET_SELECTORS, type ResolveContext, type ResolveFailure } from '../propose/target-resolver';
import { MOVE_ITEM_IDS_MAX } from '../propose/targeted-move';
import { untrustedData } from './tool-data';

const id = z.string().uuid();
const designInput = z.object({ designId: id }).strict();
const fitInput = designInput.extend({ productId: id });
const rearrangeInput = designInput.extend({ note: z.string().trim().max(200).optional() });
/** AI-29: with env AI_SEATING_GROUPS the tool also takes `intent`; without it the schema (and the model-facing definition) is unchanged. */
const rearrangeSeatingInput = rearrangeInput.extend({
  intent: z.enum(['auto', 'tv', 'conversation']).optional(),
  /** Targeted move, alternative to moveTargets: itemIds (from get_my_design) of the existing items the user named. */
  moveItemIds: z.array(z.string().min(1).max(128)).min(1).max(MOVE_ITEM_IDS_MAX).refine((ids) => new Set(ids).size === ids.length).optional(),
  /** Targeted move (preferred): describe the items; the SERVER measures the room and picks them (or answers ITEM_AMBIGUOUS). All fields required: the provider caps optional parameters. */
  moveTargets: z.array(z.object({ category: z.string().trim().min(1).max(60), selector: z.enum(TARGET_SELECTORS) }).strict()).min(1).max(MOVE_ITEM_IDS_MAX).optional(),
  /** Where the moved items go ("next to the other armchair"), described the same way, or by itemId. Never one of the moved items. */
  moveReference: z.object({ category: z.string().trim().min(1).max(60), selector: z.enum(REFERENCE_SELECTORS) }).strict().optional(),
  /** An empty string from the model means "not given" (live test: "" made the whole call INVALID_TOOL_INPUT). */
  moveReferenceItemId: z.preprocess((value) => (typeof value === 'string' && value.trim() === '' ? undefined : value), z.string().min(1).max(128).optional()),
});
const replaceInput = designInput.extend({ itemId: z.string().min(1).max(128), productId: id });
const placementInput = designInput.extend({ productIds: z.array(id).min(1).max(6).refine((ids) => new Set(ids).size === ids.length) });
const budgetInput = z.object({
  budgetTry: z.number().positive().max(100_000_000).refine((n) => Math.abs(n * 100 - Math.round(n * 100)) < 1e-6),
  roomType: z.enum(ROOM_TYPES),
  categories: z.array(z.enum(CATEGORY_SLUGS)).min(1).max(12).refine((values) => new Set(values).size === values.length).optional(),
}).strict();
const schemas = { get_my_rooms: z.object({}).strict(), get_my_design: designInput, check_fit: fitInput, propose_placement: placementInput, propose_rearrange: rearrangeInput, propose_replace: replaceInput, plan_budget: budgetInput };
const schemasFor = () => (seatingGroupsEnabled() ? { ...schemas, propose_rearrange: rearrangeSeatingInput } : schemas);
const descriptions: Record<keyof typeof schemas, string> = {
  get_my_rooms: 'Read the authenticated user\'s rooms and designs, at most 20 rooms and 20 design summaries in total.',
  get_my_design: 'Read an owned design: room dimensions, openings, at most 40 item summaries and its current TRY cost.',
  check_fit: 'Rough size, free-floor and door/walkway check for a public product in an owned design. This is a necessary-condition screen, never a placement guarantee.',
  propose_placement: 'Offer a pending placement confirmation card for 1 to 6 public products in an owned design. This does not change the design or run an AI proposal. The user must confirm in the editor.',
  propose_rearrange: 'Offer a pending confirmation card to rearrange existing items in an owned design without adding products. Use for tidy or fix-layout requests; no design changes or proposal runs until the user confirms.',
  propose_replace: 'Offer a pending confirmation card to replace a specific existing design item with a public placeable product. Read get_my_design to obtain itemId and productId; for same as item A use A\'s productId. No replacement runs until the user confirms.',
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
/** Targeted-move guidance, appended to the rearrange description only with AI_SEATING_GROUPS (the flag-off definition is unchanged). */
const TARGETED_MOVE_HINT = ' TARGETED MOVE: when the user names specific existing items to move (for example move the armchair near the door next to the other armchair, put the lamp in the corner, move the sofa to the window) call this with moveTargets, a list of {category, selector}: category = the category value get_my_design shows for the item (berjer, kanepe, ...), selector = only (the single item of that category), all, nearest_door, farthest_door, nearest_window, farthest_window, nearest_tv or farthest_tv. Do NOT pick an itemId yourself and do not guess which of two identical items is meant: the server measures the room and resolves it. When the user says where it goes relative to another item ("next to the other armchair") also give moveReference {category, selector} (selector other = the other item of that category that is not moving). If the answer is ITEM_AMBIGUOUS, ask the user ONE short question using the candidates (atM, nearestDoorM) and call again after they answer. moveItemIds (itemId values from get_my_design) is only a fallback when no descriptor fits; when both are given the descriptor wins. ALWAYS put the user\'s instruction in note (required with moveTargets or moveItemIds, max 200 characters, name the reference item, for example "next to the other armchair"). Only the resolved items move; every other item stays exactly where it is. Never use these for tidy or fix-layout requests of the whole room, and never list items the user did not name.';
const descriptionFor = (name: keyof typeof schemas) => (name === 'propose_rearrange' && seatingGroupsEnabled() ? descriptions[name] + TARGETED_MOVE_HINT : descriptions[name]);
const text = (value: string, max = 160) => value.slice(0, max);
const round = (n: number, digits = 1) => Math.round(n * 10 ** digits) / 10 ** digits;
function productCard(p: Awaited<ReturnType<ProductsService['detailForAiById']>>): ProductCard {
  return { id: p.id, slug: p.slug, name: text(p.name), price: p.price, currency: p.currency,
    vendor: text(p.vendor.companyName), category: text(p.category.name), dimsCm: { width: p.width * 100, depth: p.depth * 100, height: p.height * 100 },
    colours: p.colours.slice(0, 10).map((v) => text(v, 40)), styleTags: p.styleTags.slice(0, 10).map((v) => text(v, 40)), image: p.images[0]?.url ?? null };
}
export interface ChatDesignToolResult { content: string; is_error?: boolean; placement?: Placement; fit?: Fit; budget?: BudgetSplit }

/** Read-only owner-scoped tools; no user identity is ever accepted from a model argument. */
@Injectable()
export class ChatDesignTools {
  private readonly logger = new Logger(ChatDesignTools.name);
  readonly definitions: Tool[] = Object.entries(schemasFor()).map(([name, schema]) => ({
    name, description: descriptionFor(name as keyof typeof schemas), strict: true,
    input_schema: providerSchema(schema).schema as Tool['input_schema'],
  }));
  constructor(private readonly prisma: PrismaService, private readonly designs: DesignsService, private readonly products: ProductsService) {}

  async assertOwner(userId: string, designId: string) {
    const design = await this.designs.get(userId, designId);
    // DesignsService.get checks the design owner; repeat room ownership/deletion before exposing its document.
    const room = await this.prisma.room.findFirst({ where: { id: design.roomId, userId, deletedAt: null }, select: { id: true, name: true, document: true } });
    if (!room) throw new NotFoundException();
    return { design, room: RoomDocumentSchema.parse(room.document) };
  }

  async execute(name: string, input: unknown, userId?: string): Promise<ChatDesignToolResult> {
    if (!userId) return { content: untrustedData({ error: 'NOT_FOUND' }), is_error: true };
    if (!Object.hasOwn(schemas, name)) return { content: untrustedData({ error: 'UNKNOWN_TOOL' }), is_error: true };
    const parsed = schemasFor()[name as keyof typeof schemas].safeParse(input);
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
          const room = RoomDocumentSchema.parse(row.document);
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
      if (name === 'propose_rearrange') {
        if (!design.scene.items.length) return { content: untrustedData({ error: 'NOTHING_TO_ARRANGE' }), is_error: true };
        const { note: givenNote, intent, moveItemIds: namedIds, moveTargets, moveReference, moveReferenceItemId: givenReferenceId } = rearrangeSeatingInput.parse(parsed.data);
        const seatingIntent = seatingGroupsEnabled() ? intent : undefined;
        const fail = (error: string, extra: Record<string, unknown> = {}) => ({ content: untrustedData({ error, ...extra }), is_error: true });
        const refuse = ({ error, ...detail }: ResolveFailure) => fail(error, { ...detail, ...(error === 'ITEM_AMBIGUOUS' ? { hint: 'Ask the user one short question which one they mean, then call again. Do not guess.' } : {}) });
        const known = (itemId: string) => design.scene.items.some((candidate) => candidate.id === itemId);
        // With a reference descriptor the model's own reference id is only a hint; a non-item value ("other", "x") is ignored, not an error.
        const namedReferenceId = givenReferenceId && (known(givenReferenceId) || !moveReference) ? givenReferenceId : undefined;
        // The note is what the arrangement step reads ("next to the other armchair"). With a reference the server supplies it (live test: the
        // model looped on NOTE_REQUIRED); without one the model must say where, and the error tells it how.
        const note = givenNote || ((moveReference || namedReferenceId) ? 'Move it next to the reference item.' : undefined);
        if ((namedIds || moveTargets) && !note) return fail('NOTE_REQUIRED', { hint: 'Add "note": the user\'s instruction in a few words (e.g. "into the corner by the window"), then call again.' });
        if ((moveReference || namedReferenceId) && !(namedIds || moveTargets)) return fail('REFERENCE_NEEDS_TARGETS');
        // A named item must be an item of this design; never silently dropped.
        if (namedIds && !namedIds.every(known)) return fail('ITEM_NOT_FOUND');
        let moveItemIds = namedIds;
        let ctx: ResolveContext | undefined;
        if (moveTargets || moveReference) {
          const catalogue = await this.designs.catalogFor(design.scene);
          ctx = { room, items: design.scene.items, categoryOf: (item) => catalogue.dims.get(item.productId)?.categorySlug };
        }
        if (moveTargets && ctx) {
          // The server decides which item is meant; the model's own ids only survive when no descriptor was given.
          const resolved = resolveTargets(ctx, moveTargets);
          if (!resolved.ok) return refuse(resolved);
          if (namedIds && (namedIds.length !== resolved.itemIds.length || !namedIds.every((itemId) => resolved.itemIds.includes(itemId)))) {
            this.logger.warn({ code: 'AI_MOVE_TARGET_DISAGREE', modelIds: namedIds, resolvedIds: resolved.itemIds, descriptors: moveTargets });
          }
          moveItemIds = resolved.itemIds;
        }
        let moveReferenceItemId = namedReferenceId;
        if (moveReference && ctx) {
          const resolved = resolveReference(ctx, moveReference, moveItemIds ?? []);
          if (!resolved.ok) return refuse(resolved);
          if (namedReferenceId && namedReferenceId !== resolved.itemIds[0]) {
            this.logger.warn({ code: 'AI_MOVE_REFERENCE_DISAGREE', modelId: namedReferenceId, resolvedId: resolved.itemIds[0], descriptor: moveReference });
          }
          moveReferenceItemId = resolved.itemIds[0];
        }
        if (moveReferenceItemId && !known(moveReferenceItemId)) return fail('ITEM_NOT_FOUND');
        if (moveReferenceItemId && moveItemIds?.includes(moveReferenceItemId)) return fail('REFERENCE_IS_TARGET');
        const placement: Placement = { designId, kind: 'rearrange', products: [], ...(note ? { note } : {}), ...(seatingIntent ? { seatingIntent } : {}), ...(moveItemIds ? { moveItemIds } : {}), ...(moveItemIds && moveReferenceItemId ? { moveReferenceItemId } : {}) };
        return { content: untrustedData({ kind: 'placement', pending: true, placement }), placement };
      }
      if (name === 'propose_replace') {
        const { itemId, productId } = replaceInput.parse(parsed.data);
        const item = design.scene.items.find((candidate) => candidate.id === itemId);
        if (!item) return { content: untrustedData({ error: 'NOT_FOUND' }), is_error: true };
        const product = await this.products.detailForAiById(productId);
        // A bundle expands into independent items, so it cannot replace one item. Require current validated geometry;
        // the confirmed editor replacement still checks anchor, group and collision constraints.
        if (product.kind !== 'OBJECT' || product.isBundle || !product.currentValidatedAsset || !product.asset?.glbUrl || !isValidSize(product))
          return { content: untrustedData({ error: 'PRODUCT_NOT_PLACEABLE' }), is_error: true };
        const catalogue = await this.designs.catalogFor(design.scene);
        const itemName = catalogue.priced.get(item.productId)?.name;
        const placement: Placement = { designId, kind: 'replace', itemId, product: productCard(product), ...(itemName ? { itemName: text(itemName) } : {}) };
        return { content: untrustedData({ kind: 'placement', pending: true, placement }), placement };
      }
      if (name === 'propose_placement') {
        const { productIds } = placementInput.parse(parsed.data);
        const details = await Promise.all(productIds.map((productId) => this.products.detailForAiById(productId)));
        const placement: Placement = { designId, kind: 'place', products: details.map(productCard) };
        return { content: untrustedData({ kind: 'placement', pending: true, placement }), placement };
      }
      const catalogue = await this.designs.catalogFor(design.scene);
      if (name === 'get_my_design') {
        const bound = roomBounds(room);
        // Targeted move (flag on): where each item stands (room metres, rotation in degrees, parent for items resting on another) and how
        // far it is from the nearest door, so the model can tell "the armchair near the door" from "the other armchair".
        const layout = seatingGroupsEnabled();
        const doors = layout ? doorCentres(room) : [];
        const items = design.scene.items.slice(0, 40).map((item) => {
          const dims = catalogue.dims.get(item.productId);
          const where = layout ? { atM: { x: round(item.position.x), z: round(item.position.z) }, rotDeg: Math.round((item.rotationY * 180) / Math.PI), ...(item.parentItemId ? { parentItemId: item.parentItemId } : {}),
            ...(doors.length ? { nearestDoorM: nearestDoorM(item, doors) } : {}) } : {};
          return { itemId: item.id, productId: item.productId, name: text(catalogue.priced.get(item.productId)?.name ?? 'Unavailable product'), category: text(dims?.categorySlug ?? 'unknown'),
            dimsCm: dims ? { width: dims.width * 100, depth: dims.depth * 100, height: dims.height * 100 } : null, ...where };
        });
        return { content: untrustedData({ designId, name: text(design.name), widthM: bound?.width ?? 0, depthM: bound?.depth ?? 0, ceilingM: room.ceilingHeight,
          openingsCount: roomOpenings(room).length, ...(doors.length ? { doorsM: doors.map((door) => ({ x: round(door.x), z: round(door.z) })) } : {}),
          items, itemCount: design.itemCount, totalTry: design.cost.total }) };
      }
      const { productId } = fitInput.parse(parsed.data);
      const product = await this.products.detailForAiById(productId);
      const size = { width: product.width, depth: product.depth, height: product.height };
      const reasons: string[] = [];
      if (!isValidSize(size)) reasons.push('UNKNOWN_DIMENSIONS');
      else if (!fitsRoomAndMax(size, room)) reasons.push('ROOM_TOO_SMALL');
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
      const fit: Fit = { designId, productId, fits: reasons.length === 0, reasons: [...new Set(reasons), 'ROUGH_CHECK_ONLY'] };
      return { content: untrustedData({ kind: 'fit', ...fit }), fit };
    } catch (error) {
      return { content: untrustedData({ error: error instanceof NotFoundException ? 'NOT_FOUND' : 'DESIGN_UNAVAILABLE' }), is_error: true };
    }
  }
}
