import { randomUUID } from 'node:crypto';
import { BadRequestException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import sharp from 'sharp';
import { type DesignBake, type Prisma } from '../generated/prisma/client';
import { AppConfigService } from '../config/app-config.service';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { PrismaService } from '../prisma/prisma.service';
import { StorageService } from '../storage/storage.service';

export const ALLOWED_SHELL_RESOLUTIONS = new Set([256, 512, 1024, 2048]);
export const ALLOWED_ITEM_RESOLUTIONS = new Set([0, 256, 512, 1024]);
export const MAX_BAKE_FILE_BYTES = 4 * 1024 * 1024;
const SIGNATURE_RE = /^[0-9a-f]{64}$/;

export interface DesignBakeMetaInput {
  designVersion: number;
  sceneSignature: string;
  resolution: number;
  itemResolution: number;
  manifest: Record<string, unknown>;
}

export interface DesignBakeFiles {
  dayShell?: Express.Multer.File[];
  nightShell?: Express.Multer.File[];
  dayItems?: Express.Multer.File[];
  nightItems?: Express.Multer.File[];
}

export interface DesignBakeResponse {
  id: string;
  designId: string;
  designVersion: number;
  sceneSignature: string;
  resolution: number;
  itemResolution: number;
  manifest: unknown;
  dayShellUrl: string;
  dayItemsUrl: string | null;
  nightShellUrl: string;
  nightItemsUrl: string | null;
  totalBytes: number;
  createdAt: string;
}

export function serializeDesignBake(row: DesignBake): DesignBakeResponse {
  return {
    id: row.id,
    designId: row.designId,
    designVersion: row.designVersion,
    sceneSignature: row.sceneSignature,
    resolution: row.resolution,
    itemResolution: row.itemResolution,
    manifest: row.manifest,
    dayShellUrl: row.dayShellUrl,
    dayItemsUrl: row.dayItemsUrl,
    nightShellUrl: row.nightShellUrl,
    nightItemsUrl: row.nightItemsUrl,
    totalBytes: row.totalBytes,
    createdAt: row.createdAt.toISOString(),
  };
}

function keysOfBake(row: Pick<DesignBake, 'dayShellKey' | 'dayItemsKey' | 'nightShellKey' | 'nightItemsKey'>): string[] {
  return [row.dayShellKey, row.dayItemsKey, row.nightShellKey, row.nightItemsKey].filter(
    (k): k is string => typeof k === 'string' && k.length > 0,
  );
}

@Injectable()
export class DesignBakesService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
    private readonly storage: StorageService,
    private readonly config: AppConfigService,
  ) {}

  async list(
    userId: string,
    designId: string,
  ): Promise<{ bakes: DesignBakeResponse[]; limits: { maxResolution: number; maxPerDesign: number } }> {
    await this.assertOwnedDesign(userId, designId);
    const [bakes, ent] = await Promise.all([
      this.prisma.designBake.findMany({
        where: { designId },
        orderBy: { createdAt: 'desc' },
      }),
      this.entitlements.forUser(userId),
    ]);
    return {
      bakes: bakes.map(serializeDesignBake),
      limits: {
        maxResolution: ent.bakeMaxResolution,
        maxPerDesign: ent.bakeMaxPerDesign,
      },
    };
  }

  async upload(
    userId: string,
    designId: string,
    rawMeta: unknown,
    files: DesignBakeFiles,
  ): Promise<DesignBakeResponse> {
    // S9 audit: kill switch for bake uploads until KVKK R2 purge is implemented (should-fix S2)
    if (!this.config.get('BAKE_UPLOADS_ENABLED')) {
      throw new UnprocessableEntityException({
        code: 'FEATURE_DISABLED',
        message: 'Bake uploads are disabled.',
        details: { feature: 'BAKE_UPLOADS_ENABLED' },
      });
    }
    await this.assertOwnedDesign(userId, designId);
    const ent = await this.entitlements.forUser(userId);
    const meta = this.parseMeta(rawMeta, ent.bakeMaxResolution);

    const dayShell = files.dayShell?.[0];
    const nightShell = files.nightShell?.[0];
    const dayItems = files.dayItems?.[0];
    const nightItems = files.nightItems?.[0];

    if (!dayShell || !nightShell) {
      throw new BadRequestException({
        code: 'BAKE_FILES_REQUIRED',
        message: 'Both dayShell and nightShell WebP lightmaps are required.',
      });
    }
    if ((dayItems && !nightItems) || (!dayItems && nightItems)) {
      throw new BadRequestException({
        code: 'BAKE_ITEMS_PAIR_REQUIRED',
        message: 'dayItems and nightItems must be uploaded together.',
      });
    }
    if ((dayItems || nightItems) && meta.itemResolution === 0) {
      throw new BadRequestException({
        code: 'BAKE_META_INVALID',
        field: 'itemResolution',
        message: 'itemResolution must be > 0 when item lightmaps are provided.',
      });
    }

    await this.validateWebp(dayShell.buffer, meta.resolution, 'dayShell');
    await this.validateWebp(nightShell.buffer, meta.resolution, 'nightShell');
    if (dayItems && nightItems) {
      await this.validateWebp(dayItems.buffer, meta.itemResolution, 'dayItems');
      await this.validateWebp(nightItems.buffer, meta.itemResolution, 'nightItems');
    }

    const bakeId = randomUUID();
    const prefix = `bakes/${designId}/${bakeId}`;
    const uploadedKeys: string[] = [];

    const putWebp = async (name: string, buf: Buffer): Promise<{ key: string; url: string }> => {
      const key = `${prefix}/${name}.webp`;
      const url = await this.storage.put(key, buf, 'image/webp', 'public, max-age=31536000, immutable');
      uploadedKeys.push(key);
      return { key, url };
    };

    const totalBytes =
      dayShell.buffer.length +
      nightShell.buffer.length +
      (dayItems?.buffer.length ?? 0) +
      (nightItems?.buffer.length ?? 0);

    let dayShellObj: { key: string; url: string };
    let nightShellObj: { key: string; url: string };
    let dayItemsObj: { key: string; url: string } | null = null;
    let nightItemsObj: { key: string; url: string } | null = null;

    try {
      dayShellObj = await putWebp('day-shell', dayShell.buffer);
      nightShellObj = await putWebp('night-shell', nightShell.buffer);
      if (dayItems && nightItems) {
        dayItemsObj = await putWebp('day-items', dayItems.buffer);
        nightItemsObj = await putWebp('night-items', nightItems.buffer);
      }
    } catch (err) {
      await this.safeDeleteKeys(designId, uploadedKeys);
      throw err;
    }

    let saved: DesignBake;
    let obsoleteKeys: string[];

    try {
      const txResult = await this.prisma.$transaction(async (tx) => {
        // B-7: lock the design row to serialize concurrent uploads and enforce bakeMaxPerDesign safely.
        const locked = await tx.$queryRaw<{ id: string }[]>`
          SELECT id FROM designs WHERE id = ${designId} AND user_id = ${userId} AND deleted_at IS NULL FOR UPDATE
        `;
        if (locked.length === 0) {
          throw new NotFoundException({ code: 'NOT_FOUND', message: 'Design not found.' });
        }

        const existingSameSig = await tx.designBake.findUnique({
          where: { designId_sceneSignature: { designId, sceneSignature: meta.sceneSignature } },
        });
        const keysToDelete: string[] = [];
        if (existingSameSig) {
          keysToDelete.push(...keysOfBake(existingSameSig));
        }

        const row = await tx.designBake.upsert({
          where: { designId_sceneSignature: { designId, sceneSignature: meta.sceneSignature } },
          create: {
            id: bakeId,
            designId,
            designVersion: meta.designVersion,
            sceneSignature: meta.sceneSignature,
            resolution: meta.resolution,
            itemResolution: dayItemsObj ? meta.itemResolution : 0,
            manifest: meta.manifest as Prisma.InputJsonValue,
            dayShellKey: dayShellObj.key,
            dayShellUrl: dayShellObj.url,
            dayItemsKey: dayItemsObj?.key ?? null,
            dayItemsUrl: dayItemsObj?.url ?? null,
            nightShellKey: nightShellObj.key,
            nightShellUrl: nightShellObj.url,
            nightItemsKey: nightItemsObj?.key ?? null,
            nightItemsUrl: nightItemsObj?.url ?? null,
            totalBytes,
          },
          update: {
            designVersion: meta.designVersion,
            resolution: meta.resolution,
            itemResolution: dayItemsObj ? meta.itemResolution : 0,
            manifest: meta.manifest as Prisma.InputJsonValue,
            dayShellKey: dayShellObj.key,
            dayShellUrl: dayShellObj.url,
            dayItemsKey: dayItemsObj?.key ?? null,
            dayItemsUrl: dayItemsObj?.url ?? null,
            nightShellKey: nightShellObj.key,
            nightShellUrl: nightShellObj.url,
            nightItemsKey: nightItemsObj?.key ?? null,
            nightItemsUrl: nightItemsObj?.url ?? null,
            totalBytes,
            createdAt: new Date(),
          },
        });

        // FIFO eviction of oldest bakes exceeding plan.bakeMaxPerDesign (tie-broken by id, never evicting the just-upserted row)
        const allBakes = await tx.designBake.findMany({
          where: { designId },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
        });
        const keepLimit = Math.max(1, ent.bakeMaxPerDesign);
        const excess = allBakes
          .filter((b) => b.id !== row.id)
          .slice(Math.max(0, keepLimit - 1));
        if (excess.length > 0) {
          await tx.designBake.deleteMany({
            where: { id: { in: excess.map((b) => b.id) } },
          });
          for (const old of excess) keysToDelete.push(...keysOfBake(old));
        }

        return { row, keysToDelete };
      });
      saved = txResult.row;
      obsoleteKeys = txResult.keysToDelete;
    } catch (err) {
      await this.safeDeleteKeys(designId, uploadedKeys);
      throw err;
    }

    // Delete replaced/evicted S3 objects only AFTER transaction commit
    await this.safeDeleteKeys(designId, obsoleteKeys);
    return serializeDesignBake(saved);
  }

  async remove(userId: string, designId: string, bakeId: string): Promise<void> {
    await this.assertOwnedDesign(userId, designId);
    const existing = await this.prisma.designBake.findFirst({ where: { id: bakeId, designId } });
    if (!existing) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Design bake not found.' });
    await this.prisma.designBake.delete({ where: { id: existing.id } });
    await this.safeDeleteKeys(designId, keysOfBake(existing));
  }

  /**
   * Shared S3 + DB cleanup helper called when designs or rooms are soft-deleted.
   */
  async purgeForDesignIds(designIds: readonly string[]): Promise<void> {
    if (designIds.length === 0) return;
    const rows = await this.prisma.designBake.findMany({
      where: { designId: { in: [...designIds] } },
    });
    if (rows.length === 0) return;
    await this.prisma.designBake.deleteMany({
      where: { id: { in: rows.map((r) => r.id) } },
    });
    for (const row of rows) {
      await this.safeDeleteKeys(row.designId, keysOfBake(row));
    }
  }

  private async assertOwnedDesign(userId: string, designId: string): Promise<void> {
    const design = await this.prisma.design.findFirst({
      where: { id: designId, userId, deletedAt: null },
      select: { id: true },
    });
    if (!design) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Design not found.' });
  }

  private parseMeta(raw: unknown, maxResolution: number): DesignBakeMetaInput {
    let parsed: unknown = raw;
    if (typeof raw === 'string') {
      try {
        parsed = JSON.parse(raw);
      } catch {
        throw new BadRequestException({ code: 'BAKE_META_INVALID', field: 'meta', message: 'meta must be valid JSON.' });
      }
    }
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new BadRequestException({ code: 'BAKE_META_INVALID', field: 'meta', message: 'meta object is required.' });
    }
    const obj = parsed as Record<string, unknown>;
    const designVersion = obj.designVersion;
    const sceneSignature = obj.sceneSignature;
    const resolution = obj.resolution;
    const itemResolution = obj.itemResolution ?? 0;
    const manifest = obj.manifest;

    if (typeof designVersion !== 'number' || !Number.isInteger(designVersion) || designVersion < 1) {
      throw new BadRequestException({ code: 'BAKE_META_INVALID', field: 'designVersion', message: 'Valid designVersion is required.' });
    }
    if (typeof sceneSignature !== 'string' || !SIGNATURE_RE.test(sceneSignature)) {
      throw new BadRequestException({ code: 'BAKE_META_INVALID', field: 'sceneSignature', message: 'sceneSignature must be a 64-char hex SHA-256.' });
    }
    if (typeof resolution !== 'number' || !ALLOWED_SHELL_RESOLUTIONS.has(resolution)) {
      throw new BadRequestException({ code: 'BAKE_META_INVALID', field: 'resolution', message: 'resolution must be 256, 512, 1024, or 2048.' });
    }
    if (resolution > maxResolution) {
      throw new BadRequestException({
        code: 'BAKE_RESOLUTION_EXCEEDED',
        field: 'resolution',
        message: `Requested resolution ${resolution} exceeds plan limit ${maxResolution}.`,
        details: { maxResolution },
      });
    }
    const maxItemRes = Math.min(1024, Math.max(256, Math.floor(maxResolution / 2)));
    if (
      typeof itemResolution !== 'number' ||
      !ALLOWED_ITEM_RESOLUTIONS.has(itemResolution) ||
      itemResolution > resolution ||
      itemResolution > maxItemRes
    ) {
      throw new BadRequestException({ code: 'BAKE_META_INVALID', field: 'itemResolution', message: 'Invalid itemResolution.' });
    }
    if (!manifest || typeof manifest !== 'object' || Array.isArray(manifest)) {
      throw new BadRequestException({ code: 'BAKE_META_INVALID', field: 'manifest', message: 'manifest object is required.' });
    }
    const manifestJson = JSON.stringify(manifest);
    if (manifestJson.length > 262_144 || manifestJson.includes('\\u0000') || manifestJson.includes('\u0000')) {
      throw new BadRequestException({ code: 'BAKE_META_INVALID', field: 'manifest', message: 'manifest exceeds size limit or contains invalid characters.' });
    }

    return {
      designVersion,
      sceneSignature,
      resolution,
      itemResolution,
      manifest: manifest as Record<string, unknown>,
    };
  }

  private async validateWebp(buffer: Buffer, maxDim: number, field: string): Promise<void> {
    if (!buffer || buffer.length === 0 || buffer.length > MAX_BAKE_FILE_BYTES) {
      throw new BadRequestException({ code: 'BAKE_FILE_INVALID', field, message: `WebP file ${field} is empty or exceeds 4 MB.` });
    }
    try {
      const meta = await sharp(buffer, { failOn: 'error' }).metadata();
      if (meta.format !== 'webp') {
        throw new Error('not webp');
      }
      if (!meta.width || !meta.height || meta.width > maxDim || meta.height > maxDim) {
        throw new Error('dimensions');
      }
    } catch {
      throw new BadRequestException({
        code: 'BAKE_FILE_INVALID',
        field,
        message: `Invalid WebP lightmap for ${field} (format must be WebP and dimensions <= ${maxDim}px).`,
      });
    }
  }

  private async safeDeleteKeys(designId: string, keys: readonly string[]): Promise<void> {
    const prefix = `bakes/${designId}/`;
    for (const key of keys) {
      if (!key.startsWith(prefix) || key.includes('..') || /[?#%\\]/.test(key)) continue;
      try {
        await this.storage.delete(key);
      } catch {
        // Best-effort post-commit S3 cleanup
      }
    }
  }
}
