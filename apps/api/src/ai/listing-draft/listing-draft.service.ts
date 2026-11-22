import { GetObjectCommand } from '@aws-sdk/client-s3';
import { Injectable, NotFoundException } from '@nestjs/common';
import { randomUUID } from 'node:crypto';
import sharp from 'sharp';
import { ZodError } from 'zod';
import { PrismaService } from '../../prisma/prisma.service';
import { StorageService } from '../../storage/storage.service';
import { monthWindow } from '../../vendor/quota-usage';
import { AiHttpException } from '../ai-http';
import { AiLeaseService } from '../ai-lease.service';
import { AiClient } from '../ai.client';
import { AiError } from '../ai.errors';
import type { AiInputMessage } from '../ai.types';
import { LISTING_DRAFT_PREFIX, listingDraftMessages } from './listing-draft.prompt';
import { listingDraftProvider, normalizeListingDraft } from './listing-draft.schema';
import type { ListingDraftResponseDto } from './listing-draft.dto';

@Injectable()
export class ListingDraftService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly storage: StorageService,
    private readonly ai: AiClient,
    private readonly leases: AiLeaseService,
  ) {}

  async draft(vendorId: string, productId: string, signal?: AbortSignal): Promise<ListingDraftResponseDto> {
    // Scope the read itself: neither another tenant's product nor a deleted listing enters a prompt.
    const product = await this.prisma.product.findFirst({
      where: { id: productId, vendorId, deletedAt: null },
      select: {
        name: true, description: true, width: true, depth: true, height: true,
        materials: true, colours: true, styleTags: true,
        category: { select: { slug: true, name: true } },
        images: { orderBy: [{ sortOrder: 'asc' }, { id: 'asc' }], take: 4, select: { objectKey: true } },
      },
    });
    if (!product) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Not found.' });
    // Hold the vendor lease over both the preflight and success receipt, not just the paid call.
    const lease = await this.leases.acquire(`vendor:${vendorId}`);
    try {
      const vendor = await this.prisma.vendorProfile.findUniqueOrThrow({
        where: { id: vendorId }, select: { plan: { select: { aiEnabled: true, aiAllowance: true } } },
      });
      const { start, end } = monthWindow();
      const where = { vendorId, createdAt: { gte: start, lt: end } };
      const used = await this.prisma.vendorAiUsage.count({ where });
      if (!vendor.plan.aiEnabled) throw new AiHttpException(429, 'AI_NOT_ENABLED', 'AI is not included in this plan.');
      const limit = vendor.plan.aiAllowance;
      if (used >= limit) throw new AiHttpException(429, 'VENDOR_AI_QUOTA', 'The monthly AI allowance is exhausted.');
      const { images: storedImages, ...fields } = product;
      const images: AiInputMessage['content'][number][] = [];
      for (const image of storedImages.slice(0, 4)) {
        if (signal?.aborted) throw new AiError('AI_ABORTED');
        try {
          // Read only server-owned keys; never fetch a URL supplied in vendor text.
          const object = await this.storage.client.send(new GetObjectCommand({ Bucket: this.storage.bucket, Key: image.objectKey }));
          if (!object.Body || (object.ContentLength ?? 0) > 8 * 1024 * 1024) continue;
          const bytes = await object.Body.transformToByteArray();
          if (bytes.length > 8 * 1024 * 1024) continue;
          let data = await sharp(bytes, { limitInputPixels: 40_000_000 }).rotate()
            .resize({ width: 1024, height: 1024, fit: 'inside', withoutEnlargement: true }).jpeg({ quality: 80 }).toBuffer();
          if (data.length > 160_000) data = await sharp(data).resize({ width: 768, height: 768, fit: 'inside' }).jpeg({ quality: 55 }).toBuffer();
          if (data.length > 160_000) continue;
          images.push({ type: 'image', source: { type: 'base64', mediaType: 'image/jpeg', data: data.toString('base64') } });
        } catch {
          // A missing or corrupt optional photograph does not prevent a text-only draft.
        }
      }
      let draft;
      try {
        draft = (await this.ai.generate({
          feature: 'listing', vendorId, operationId: randomUUID(), lease,
          systemPrefix: LISTING_DRAFT_PREFIX, schema: listingDraftProvider.schema as Record<string, unknown>,
          messages: listingDraftMessages(fields, images), effort: 'low', maxTokens: 900,
          parse: normalizeListingDraft, ...(signal ? { signal } : {}),
        })).data;
        // Keep this boundary explicit even when a fake or alternate AiClient is used.
        draft = normalizeListingDraft(draft);
      } catch (error) {
        if (error instanceof AiError && error.code === 'AI_NOT_CONFIGURED')
          throw new AiHttpException(503, 'AI_NOT_CONFIGURED', 'The AI assistant is not configured.');
        if ((error instanceof AiError && error.code === 'AI_INVALID_OUTPUT') || error instanceof ZodError ||
          (error instanceof Error && error.message === 'Invalid description length'))
          throw new AiHttpException(502, 'AI_INVALID_OUTPUT', 'The AI assistant returned an unusable answer.');
        throw error;
      }
      await lease.renew();
      await this.prisma.vendorAiUsage.create({ data: { vendorId, productId, kind: 'LISTING_DRAFT' } });
      return { ...draft, usage: { used: used + 1, limit } };
    } finally {
      await lease.release();
    }
  }
}
