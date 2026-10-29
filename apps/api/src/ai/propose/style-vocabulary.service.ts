import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { DEFAULT_STYLE_VOCABULARY, MIN_VENDORS_FOR_STYLE, PLAIN_STYLE_TAG } from './vocabulary';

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
  constructor(private readonly prisma: PrismaService) {}

  async styles(now: number = Date.now()): Promise<string[]> {
    if (this.cache && now - this.cache.at < STYLE_CACHE_MS) return this.cache.styles;
    let styles: string[] = [];
    try {
      const rows = await this.prisma.$queryRaw<{ tag: string }[]>`
        SELECT tag FROM (SELECT unnest(style_tags) AS tag, vendor_id FROM products
          WHERE status = 'ACTIVE' AND deleted_at IS NULL AND taken_down_at IS NULL) t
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
}
