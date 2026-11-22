import type { AppConfigService } from '../../config/app-config.service';
import type { AiClient } from '../ai.client';
import { AI_TOKEN_CAPS, type AiImageBlock, type AiResult } from '../ai.types';
import { enrichMessages, enrichSystemPrefix, type EnrichProduct } from './enrich.prompt';
import { enrichmentJsonSchema, parseEnrichment, type ParsedEnrichment } from './enrich.schema';
export type { EnrichProduct } from './enrich.prompt';
export type EnrichImageLoader = (image: NonNullable<EnrichProduct['mainImage']>) => Promise<AiImageBlock>;

/** A pure proposal job: only AiClient's normal ledger write occurs; vendor/catalogue rows are never edited. */
export class EnrichService {
  private readonly prefix: string;
  private readonly schema: Record<string, unknown>;
  private readonly leafSlugs: readonly string[];
  constructor(
    private readonly ai: Pick<AiClient, 'generate'>,
    private readonly config: Pick<AppConfigService, 'aiEnrich'>,
    leafSlugs: readonly string[],
    private readonly loadImage?: EnrichImageLoader,
  ) {
    this.leafSlugs = [...leafSlugs];
    this.prefix = enrichSystemPrefix(this.leafSlugs);
    this.schema = enrichmentJsonSchema(this.leafSlugs);
  }
  async enrichOne(product: EnrichProduct, options: { withImage: boolean; operationId: string }): Promise<AiResult<ParsedEnrichment>> {
    // Touch the dedicated setting explicitly; AiClient is authoritative for feature-to-model routing.
    if (!this.config.aiEnrich.model) throw new Error('Enrichment model is not configured');
    let image: AiImageBlock | undefined;
    if (options.withImage) {
      if (!product.mainImage || !this.loadImage) throw new Error('Enrichment image unavailable');
      image = await this.loadImage(product.mainImage);
    }
    return this.ai.generate({
      feature: 'catalog-enrich', operationId: options.operationId, systemPrefix: this.prefix,
      schema: this.schema, messages: enrichMessages(product, image), effort: 'low', maxTokens: AI_TOKEN_CAPS['catalog-enrich'],
      parse: (json) => parseEnrichment(json, this.leafSlugs),
    });
  }
}
