import { Injectable, NotFoundException } from '@nestjs/common';
import type { Tool } from '@anthropic-ai/sdk/resources/messages';
import { z } from 'zod';
import { ProductsService, type ProductCard as CatalogCard } from '../../catalog/products.service';
import { providerSchema } from '../provider-schema';
import type { ProductCard } from './chat.events';

const label = z.string().trim().min(1).max(120);
const id = z.string().uuid();
const search = z.object({
  query: label.optional(), category: label.optional(), priceMin: z.number().nonnegative().optional(), priceMax: z.number().nonnegative().optional(),
  colours: z.array(label).max(10).optional(), styles: z.array(label).max(10).optional(),
  maxWidthCm: z.number().positive().max(100_000).optional(), maxDepthCm: z.number().positive().max(100_000).optional(), maxHeightCm: z.number().positive().max(100_000).optional(),
  limit: z.number().int().min(1).max(10),
}).strict();
const get = z.object({ id }).strict();
const compare = z.object({ ids: z.array(id).min(2).max(4).refine((ids) => new Set(ids).size === ids.length) }).strict();
const schemas = { search_products: search, get_product: get, compare_products: compare };
export interface ChatToolResult { content: string; is_error?: boolean; products?: ProductCard[] }
/** JSON remains inside an explicit data envelope even if a vendor embeds delimiter-looking text. */
export function untrustedData(data: unknown): string {
  return `<UNTRUSTED_DATA>\n${JSON.stringify(data).replace(/</g, '\\u003c').replace(/>/g, '\\u003e')}\n</UNTRUSTED_DATA>`;
}
const compactText = (s: string, max = 160): string => s.slice(0, max);
function card(p: CatalogCard, tags?: { colours: string[]; styleTags: string[] }): ProductCard {
  return { id: p.id, slug: p.slug, name: compactText(p.name), price: p.price, currency: p.currency,
    vendor: compactText(p.vendor.companyName), category: compactText(p.category.name),
    dimsCm: { width: p.width * 100, depth: p.depth * 100, height: p.height * 100 },
    colours: (tags?.colours ?? []).slice(0, 10).map((value) => compactText(value, 40)), styleTags: (tags?.styleTags ?? []).slice(0, 10).map((value) => compactText(value, 40)), image: p.thumbnailUrl };
}
@Injectable()
export class ChatTools {
  readonly definitions: Tool[] = Object.entries(schemas).map(([name, schema]) => ({
    name, description: ({ search_products: 'Search publicly visible catalogue products with optional filters. Dimensions are centimetres.', get_product: 'Read a public product by UUID.', compare_products: 'Compare 2 to 4 public products by UUID.' })[name],
    input_schema: providerSchema(schema).schema as Tool['input_schema'], strict: true,
  }));
  constructor(private readonly products: ProductsService) {}

  async execute(name: string, input: unknown): Promise<ChatToolResult> {
    if (!Object.hasOwn(schemas, name)) return { content: untrustedData({ error: 'UNKNOWN_TOOL' }), is_error: true };
    const parsed = schemas[name as keyof typeof schemas].safeParse(input);
    if (!parsed.success) return { content: untrustedData({ error: 'INVALID_TOOL_INPUT' }), is_error: true };
    try {
      if (name === 'search_products') {
        const q = search.parse(parsed.data);
        if (q.priceMin !== undefined && q.priceMax !== undefined && q.priceMin > q.priceMax) return { content: untrustedData({ error: 'INVALID_TOOL_INPUT' }), is_error: true };
        const page = await this.products.list({ q: q.query, category: q.category, priceMin: q.priceMin, priceMax: q.priceMax, colour: q.colours, style: q.styles,
          maxWidthCm: q.maxWidthCm, maxDepthCm: q.maxDepthCm, maxHeightCm: q.maxHeightCm, page: 1, pageSize: q.limit }, { skipFacets: true });
        const limited = page.items.slice(0, q.limit);
        const tags = await this.products.aiCandidateTagsByIds(limited.map((p) => p.id));
        const byId = new Map(tags.map((p) => [p.id, p]));
        // The tag read repeats visibility: never return an item withdrawn between the two reads.
        const items = limited.filter((p) => byId.has(p.id)).map((p) => card(p, byId.get(p.id)));
        return { content: untrustedData({ items, total: page.total }), products: items };
      }
      const ids = name === 'get_product' ? [get.parse(parsed.data).id] : compare.parse(parsed.data).ids;
      const details = await Promise.all(ids.map((productId) => this.products.detailForAiById(productId)));
      const items = details.map((p) => ({
        id: p.id, slug: p.slug, name: compactText(p.name), price: p.price, currency: p.currency,
        vendor: compactText(p.vendor.companyName), category: compactText(p.category.name),
        dimsCm: { width: p.width * 100, depth: p.depth * 100, height: p.height * 100 },
        colours: p.colours.slice(0, 10).map((value) => compactText(value, 40)), styleTags: p.styleTags.slice(0, 10).map((value) => compactText(value, 40)), image: p.images[0]?.url ?? null,
      }));
      const rows = details.map((p, i) => ({ ...items[i], description: compactText(p.description ?? '', 500), stock: p.stock, leadTimeDays: p.leadTimeDays, brand: p.brand ? compactText(p.brand) : null, materials: p.materials.slice(0, 10).map((value) => compactText(value, 40)),
        variants: p.variants.slice(0, 10).map((v) => ({ name: compactText(v.name), priceDelta: v.priceDelta, available: v.available })) }));
      return { content: untrustedData(name === 'get_product' ? rows[0] : { items: rows }), products: items };
    } catch (error) {
      return { content: untrustedData({ error: error instanceof NotFoundException ? 'PRODUCT_NOT_FOUND' : 'CATALOG_UNAVAILABLE' }), is_error: true };
    }
  }
}
