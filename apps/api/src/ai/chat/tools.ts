import { Injectable, NotFoundException, Optional } from '@nestjs/common';
import type { Tool } from '@anthropic-ai/sdk/resources/messages';
import { z } from 'zod';
import { ProductsService, type ProductCard as CatalogCard } from '../../catalog/products.service';
import { DISPLAY_ONLY_PRODUCT_SELECT, isDisplayOnly } from '../../catalog/display-only';
import { providerSchema } from '../provider-schema';
import { searchVariants } from './search-expansion';
import type { ProductCard, StoreMap, Placement, Fit, BudgetSplit, InquiryDraft, ModularConfiguration } from './chat.events';
import { PrismaService } from '../../prisma/prisma.service';
import { PUBLIC_PRODUCT_INPUT } from '../../catalog/public-where';

const label = z.string().trim().min(1).max(120);
/** The tool is loose (no provider-enforced shape): a model that leaves out the placeholder fields still gets its filter. */
const fillOpening = (value: unknown) => (value === '' || value === null || value === undefined ? undefined : typeof value === 'object' && !Array.isArray(value) ? { designId: '', openingId: '', kind: '', widthCm: 0, heightCm: 0, ...value } : value);
const id = z.string().uuid();
const search = z.object({
  query: label.optional(), category: label.optional(), priceMin: z.number().nonnegative().optional(), priceMax: z.number().nonnegative().optional(),
  colours: z.array(label).max(10).optional(), styles: z.array(label).max(10).optional(),
  maxWidthCm: z.number().positive().max(100_000).optional(), maxDepthCm: z.number().positive().max(100_000).optional(), maxHeightCm: z.number().positive().max(100_000).optional(),
  /** AI-37: only products that fit one opening. All fields required inside (the provider caps optional parameters): "" and 0 mean "not given". */
  forOpening: z.preprocess(fillOpening, z.object({ designId: z.string().max(40), openingId: z.string().max(64), kind: z.enum(['DOOR', 'WINDOW', '']), widthCm: z.number().min(0).max(1000), heightCm: z.number().min(0).max(1000) }).strict().optional()),
  limit: z.preprocess((value) => (value === undefined ? 5 : value), z.number().int().min(1).max(10)),
}).strict();
const get = z.object({ id }).strict();
const locate = z.object({ productId: id }).strict();
const compare = z.object({ ids: z.array(id).min(2).max(4).refine((ids) => new Set(ids).size === ids.length) }).strict();
const schemas = { search_products: search, get_product: get, compare_products: compare, vendor_locations: locate };
export interface ChatToolResult { content: string; is_error?: boolean; products?: ProductCard[]; map?: StoreMap; placement?: Placement; fit?: Fit; budget?: BudgetSplit; inquiry?: InquiryDraft; modular?: ModularConfiguration }
import { untrustedData } from './tool-data';
export { untrustedData } from './tool-data';
import { ChatDesignTools, LOOSE_TOOLS, type ChatTurn } from './design-tools';
import type { InteractionContext } from '../propose/interaction-context';
import { openingSpecView, type OpeningSpecRow } from './opening-chat';
const compactText = (s: string, max = 160): string => s.slice(0, max);
function card(p: CatalogCard, tags?: { colours: string[]; styleTags: string[] }): ProductCard {
  return { id: p.id, slug: p.slug, name: compactText(p.name), price: p.price, currency: p.currency,
    vendor: compactText(p.vendor.companyName), category: compactText(p.category.name),
    dimsCm: { width: p.width * 100, depth: p.depth * 100, height: p.height * 100 },
    colours: (tags?.colours ?? []).slice(0, 10).map((value) => compactText(value, 40)), styleTags: (tags?.styleTags ?? []).slice(0, 10).map((value) => compactText(value, 40)), image: p.thumbnailUrl, displayOnly: p.displayOnly };
}
@Injectable()
export class ChatTools {
  readonly definitions: Tool[] = Object.entries(schemas).map(([name, schema]) => ({
    name, description: ({ search_products: 'Search publicly visible catalogue products. Always pass query words or a category slug (a call with neither is refused). Product names are mostly English and many products have no colour/style tags, so the server also tries English words, colour words in the text and the category as words, always keeping price and size limits; widenedSearch lists which of these found extra items. Put the colour in colours or the query, not both. Category is a slug (e.g. berjer, kanepe, sehpa); similar items may be filed under a neighbouring category. Dimensions are centimetres. Door, window and curtain rows carry an opening spec (type, operation, clear size, sill) or curtain type. To list only doors/windows that fit one opening pass forOpening {designId, openingId (from get_my_design), kind, widthCm, heightCm} with "" or 0 for fields not used: designId+openingId, or designId+kind when the design has a single opening of that kind, or kind+widthCm+heightCm for a bare size; each row is marked fits or needs_opening_resize. With a window and category perde only curtains whose width suits the window are listed.', get_product: 'Read a public product by UUID. displayOnly: true means a display product that is not for sale, quote or inquiry.', compare_products: 'Compare 2 to 4 public products by UUID.', vendor_locations: 'Where can the user see or buy a product: the store addresses of its vendor. A display product (displayOnly: true) is not for sale anywhere: say so. The app shows them on a small map under your answer, so describe them in one short sentence (city, district) and do not list coordinates.' })[name],
    input_schema: providerSchema(schema).schema as Tool['input_schema'], strict: !LOOSE_TOOLS.has(name),
  }));
  constructor(private readonly products: ProductsService, private readonly prisma: PrismaService, @Optional() private readonly designTools?: ChatDesignTools) {}

  definitionsFor(userId?: string): Tool[] {
    return userId && this.designTools ? [...this.definitions, ...this.designTools.definitions] : this.definitions;
  }
  async assertDesignOwner(userId: string, designId: string): Promise<void> {
    if (!this.designTools) throw new NotFoundException();
    await this.designTools.assertOwner(userId, designId);
  }

  async execute(name: string, input: unknown, userId?: string, interaction?: InteractionContext, turn?: ChatTurn): Promise<ChatToolResult> {
    if (this.designTools?.definitions.some((tool) => tool.name === name)) return turn ? this.designTools.execute(name, input, userId, interaction, turn) : interaction ? this.designTools.execute(name, input, userId, interaction) : this.designTools.execute(name, input, userId);
    if (!Object.hasOwn(schemas, name)) return { content: untrustedData({ error: 'UNKNOWN_TOOL' }), is_error: true };
    const parsed = schemas[name as keyof typeof schemas].safeParse(input);
    // Name the offending fields (paths only, never values) so the model can correct the call.
    if (!parsed.success) return { content: untrustedData({ error: 'INVALID_TOOL_INPUT', fields: [...new Set(parsed.error.issues.map((issue) => issue.path.join('.') || '(root)'))].slice(0, 5) }), is_error: true };
    try {
      if (name === 'search_products') {
        const q = search.parse(parsed.data);
        if (q.priceMin !== undefined && q.priceMax !== undefined && q.priceMin > q.priceMax) return { content: untrustedData({ error: 'INVALID_TOOL_INPUT' }), is_error: true };
        if (q.forOpening && (q.forOpening.designId || q.forOpening.openingId || q.forOpening.kind || q.forOpening.widthCm || q.forOpening.heightCm)) {
          const { designId, openingId, kind, widthCm, heightCm } = q.forOpening;
          if (designId && !id.safeParse(designId).success) return { content: untrustedData({ error: 'INVALID_TOOL_INPUT', fields: ['forOpening.designId'] }), is_error: true };
          if (!this.designTools) return { content: untrustedData({ error: 'NOT_FOUND' }), is_error: true };
          return this.designTools.searchForOpening(userId, { query: q.query, category: q.category, priceMin: q.priceMin, priceMax: q.priceMax, limit: q.limit,
            ...(designId ? { designId } : {}), ...(openingId ? { openingId } : {}), ...(kind ? { openingKind: kind } : {}), ...(widthCm ? { openingWidthCm: widthCm } : {}), ...(heightCm ? { openingHeightCm: heightCm } : {}) });
        }
        // A bare {limit} call returned whatever the catalogue lists first (TV units for "orta sehpa"); ask for words instead.
        if (!q.query && !q.category)
          return { content: untrustedData({ error: 'QUERY_REQUIRED', hint: 'Call search_products again with query words (e.g. "orta sehpa coffee table") or a category slug.' }), is_error: true };
        // Price and size limits always hold; the wider variants only relax wording, tags and category (see search-expansion).
        const found: CatalogCard[] = [];
        const widened: string[] = [];
        let total = 0;
        for (const variant of searchVariants(q)) {
          if (found.length >= q.limit) break;
          const page = await this.products.list({ q: variant.query, category: variant.category ? q.category : undefined, priceMin: q.priceMin, priceMax: q.priceMax,
            colour: variant.tags ? q.colours : undefined, style: variant.tags ? q.styles : undefined,
            maxWidthCm: q.maxWidthCm, maxDepthCm: q.maxDepthCm, maxHeightCm: q.maxHeightCm, page: 1, pageSize: q.limit }, { skipFacets: true });
          if (variant.reason === 'as_given') total = page.total;
          const fresh = page.items.filter((p) => !found.some((f) => f.id === p.id));
          if (fresh.length && variant.reason !== 'as_given') widened.push(variant.reason);
          found.push(...fresh);
        }
        const limited = found.slice(0, q.limit);
        const tags = await this.products.aiCandidateTagsByIds(limited.map((p) => p.id), { specs: true });
        const byId = new Map(tags.map((p) => [p.id, p]));
        // The tag read repeats visibility: never return an item withdrawn between the two reads.
        const items = limited.filter((p) => byId.has(p.id)).map((p) => card(p, byId.get(p.id)));
        // The opening or curtain spec goes to the model only, not into the card events the app parses.
        const rows = items.map((item) => { const spec = byId.get(item.id);
          return { ...item, ...(spec?.opening ? { opening: openingSpecView(spec.opening as OpeningSpecRow) } : {}), ...(spec?.curtain ? { curtain: { type: spec.curtain.curtainType } } : {}) }; });
        return { content: untrustedData({ items: rows, total, ...(widened.length ? { widenedSearch: [...new Set(widened)] } : {}) }), products: items };
      }
      if (name === 'vendor_locations') {
        const { productId } = locate.parse(parsed.data);
        const product = await this.prisma.product.findFirst({
          where: { id: productId, ...PUBLIC_PRODUCT_INPUT },
          select: { ...DISPLAY_ONLY_PRODUCT_SELECT, vendor: { select: { companyName: true, slug: true, locations: {
            where: { latitude: { not: null }, longitude: { not: null } }, take: 10, orderBy: { name: 'asc' },
            select: { id: true, name: true, address: true, city: true, district: true, latitude: true, longitude: true },
          } } } },
        });
        if (!product) return { content: untrustedData({ error: 'PRODUCT_NOT_FOUND' }), is_error: true };
        const map: StoreMap = {
          vendorName: compactText(product.vendor.companyName), vendorSlug: product.vendor.slug,
          locations: product.vendor.locations.map((l) => ({ id: l.id, name: compactText(l.name), address: compactText(l.address, 200), city: compactText(l.city, 60),
            district: l.district ? compactText(l.district, 60) : null, latitude: l.latitude!, longitude: l.longitude! })),
        };
        return { content: untrustedData({ kind: 'store_map', displayOnly: isDisplayOnly(product), ...map }), map };
      }
      const ids = name === 'get_product' ? [get.parse(parsed.data).id] : compare.parse(parsed.data).ids;
      const details = await Promise.all(ids.map((productId) => this.products.detailForAiById(productId)));
      const items = details.map((p) => ({
        id: p.id, slug: p.slug, name: compactText(p.name), price: p.price, currency: p.currency,
        vendor: compactText(p.vendor.companyName), category: compactText(p.category.name),
        dimsCm: { width: p.width * 100, depth: p.depth * 100, height: p.height * 100 },
        colours: p.colours.slice(0, 10).map((value) => compactText(value, 40)), styleTags: p.styleTags.slice(0, 10).map((value) => compactText(value, 40)), image: p.images[0]?.url ?? null,
        displayOnly: p.displayOnly,
      }));
      const rows = details.map((p, i) => ({ ...items[i], description: compactText(p.description ?? '', 500), stock: p.stock, leadTimeDays: p.leadTimeDays, brand: p.brand ? compactText(p.brand) : null, materials: p.materials.slice(0, 10).map((value) => compactText(value, 40)),
        ...(p.opening ? { opening: openingSpecView(p.opening as OpeningSpecRow) } : {}), ...(p.curtain ? { curtain: { type: p.curtain.curtainType } } : {}),
        variants: p.variants.slice(0, 10).map((v) => ({ name: compactText(v.name), priceDelta: v.priceDelta, available: v.available })) }));
      return { content: untrustedData(name === 'get_product' ? rows[0] : { items: rows }), products: items };
    } catch (error) {
      return { content: untrustedData({ error: error instanceof NotFoundException ? 'PRODUCT_NOT_FOUND' : 'CATALOG_UNAVAILABLE' }), is_error: true };
    }
  }
}
