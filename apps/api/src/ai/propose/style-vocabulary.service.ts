import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../prisma/prisma.service';
import { DEFAULT_STYLE_VOCABULARY } from './vocabulary';

export const STYLE_CACHE_MS = 10 * 60_000;
/** Style tags become enum members of the provider schema and lines of the system prompt, so only plain words qualify. */
const PLAIN_TAG = /^[\p{L}\p{N}][\p{L}\p{N} -]{0,29}$/u;

/** The 30 most used catalogue style tags (sorted, cached 10 minutes); a built-in list when the catalogue has none. */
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
        SELECT tag FROM (SELECT unnest(style_tags) AS tag FROM products
          WHERE status = 'ACTIVE' AND deleted_at IS NULL AND taken_down_at IS NULL) t
        GROUP BY tag ORDER BY count(*) DESC, tag LIMIT 60`;
      styles = rows.map((r) => r.tag.normalize('NFKC').trim().toLowerCase()).filter((t) => PLAIN_TAG.test(t));
    } catch {
      this.logger.warn({ code: 'AI_STYLE_VOCABULARY_FAILED' });
    }
    const list = [...new Set(styles)].slice(0, 30).sort();
    const result = list.length ? list : [...DEFAULT_STYLE_VOCABULARY];
    this.cache = { at: now, styles: result };
    return result;
  }
}
