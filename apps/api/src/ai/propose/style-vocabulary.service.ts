import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { CATEGORY_SLUGS, DEFAULT_STYLE_VOCABULARY, MIN_VENDORS_FOR_STYLE, PLAIN_STYLE_TAG } from './vocabulary';

export const STYLE_CACHE_MS = 10 * 60_000;

/**
 * The catalogue style tags that may EXTEND the fixed curated vocabulary (sorted, cached 10 minutes): plain words used by at
 * least `MIN_VENDORS_FOR_STYLE` distinct vendors on live products. One vendor's tag can never qualify, so it cannot steer
 * the model for every user. The tags are untrusted data: they join the output enum and the untrusted data block, never the
 * trusted system prompt. Empty when the catalogue has none (the curated vocabulary alone is enough).
 */
@Injectable()
export class StyleVocabularyService {
  private readonly logger = new Logger(StyleVocabularyService.name);
  private cache?: { at: number; styles: string[] };
  private categoryCache?: { at: number; slugs: string[] };
  constructor(private readonly prisma: PrismaService) {}

  async styles(now: number = Date.now()): Promise<string[]> {
    if (this.cache && now - this.cache.at < STYLE_CACHE_MS) return this.cache.styles;
    let styles: string[] = [];
    try {
      const rows = await this.prisma.$queryRaw<{ tag: string }[]>`
        SELECT tag FROM (SELECT unnest(style_tags) AS tag, vendor_id FROM products
          WHERE status = 'ACTIVE' AND deleted_at IS NULL AND taken_down_at IS NULL AND is_test_listing = false
            AND NOT EXISTS (SELECT 1 FROM vendor_profiles tv WHERE tv.id = products.vendor_id AND tv.is_test)) t
        GROUP BY tag HAVING count(DISTINCT vendor_id) >= ${MIN_VENDORS_FOR_STYLE}
        ORDER BY count(DISTINCT vendor_id) DESC, tag LIMIT 60`;
      styles = rows.map((r) => r.tag.normalize('NFKC').trim().toLowerCase()).filter((t) => PLAIN_STYLE_TAG.test(t));
    } catch {
      this.logger.warn({ code: 'AI_STYLE_VOCABULARY_FAILED' });
    }
    const curated = new Set<string>(DEFAULT_STYLE_VOCABULARY);
    const result = [...new Set(styles)].filter((t) => !curated.has(t)).sort().slice(0, 20);
    this.cache = { at: now, styles: result };
    return result;
  }

  /**
   * AI-15: leaf categories of the curated tree with at least one live product (sorted, cached 10 minutes), so a designer note's IDEA
   * names only something the catalogue can serve. Closed vocabulary only (slugs outside `CATEGORY_SLUGS` are dropped); empty on a
   * failure (the notes then simply suggest no category).
   */
  async categories(now: number = Date.now()): Promise<string[]> {
    if (this.categoryCache && now - this.categoryCache.at < STYLE_CACHE_MS) return this.categoryCache.slugs;
    let slugs: string[] = [];
    try {
      const rows = await this.prisma.$queryRaw<{ slug: string }[]>`
        SELECT DISTINCT c.slug FROM products p JOIN categories c ON c.id = p.category_id
        WHERE p.status = 'ACTIVE' AND p.deleted_at IS NULL AND p.taken_down_at IS NULL AND p.is_test_listing = false
          AND NOT EXISTS (SELECT 1 FROM vendor_profiles tv WHERE tv.id = p.vendor_id AND tv.is_test)`;
      const allowed = new Set<string>(CATEGORY_SLUGS);
      slugs = [...new Set(rows.map((r) => r.slug))].filter((slug) => allowed.has(slug)).sort();
    } catch {
      this.logger.warn({ code: 'AI_CATEGORY_VOCABULARY_FAILED' });
    }
    this.categoryCache = { at: now, slugs };
    return slugs;
  }
}
