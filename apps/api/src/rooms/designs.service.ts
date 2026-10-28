import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
  UnprocessableEntityException,
} from '@nestjs/common';
import {
  emptyScene,
  RoomDocumentSchema,
  type SceneDocument,
  SceneDocumentSchema,
} from '@keyif/scene-schema';
import {
  type CostSummary,
  type PricedProduct,
  type ProductDims,
  summarizeCost,
  surfaceProductIds,
  surfaceReferences,
  openingProductRefs,
  openingProductIds,
  roomOpenings,
  geometricSize,
  validateScene,
  type ValidationResult,
} from '@keyif/scene-engine';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { type Design, InteractionType, type Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

export interface DesignView {
  id: string;
  roomId: string;
  name: string;
  version: number;
  itemCount: number;
  thumbnailUrl: string | null;
  scene: SceneDocument;
  createdAt: string;
  updatedAt: string;
}

export interface DesignSaveResult extends DesignView {
  validation: ValidationResult;
  cost: CostSummary;
}

/**
 * FR-DSN-11/12/15/16/26 server side: designs are versioned scene documents; every save
 * re-runs the deterministic validation with catalog dimensions (never client-supplied)
 * and returns the authoritative cost summary.
 */
@Injectable()
export class DesignsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
  ) {}

  async listMine(userId: string, roomId?: string): Promise<DesignView[]> {
    const rows = await this.prisma.design.findMany({
      where: { userId, deletedAt: null, ...(roomId ? { roomId } : {}) },
      orderBy: { updatedAt: 'desc' },
    });
    return rows.map((d) => this.view(d));
  }

  async get(userId: string, id: string): Promise<DesignSaveResult> {
    const design = await this.owned(userId, id);
    const scene = SceneDocumentSchema.parse(design.scene);
    const { validation, cost } = await this.evaluate(design.roomId, scene);
    return { ...this.view(design), validation, cost };
  }

  async create(userId: string, roomId: string, name: string): Promise<DesignView> {
    const room = await this.prisma.room.findFirst({
      where: { id: roomId, userId, deletedAt: null },
    });
    if (!room) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
    await this.entitlements.assertUser(userId, 'design.create');
    const scene = emptyScene(roomId);
    const design = await this.prisma.design.create({
      data: {
        userId,
        roomId,
        name,
        scene: scene as unknown as Prisma.InputJsonValue,
        itemCount: 0,
      },
    });
    return this.view(design);
  }

  /**
   * Optimistic concurrency: the client sends the version it loaded; a stale save is refused
   * (409) so two tabs cannot silently overwrite each other. `autosave` marks FR-DSN-11 idle saves.
   */
  async save(
    userId: string,
    id: string,
    input: { scene: unknown; baseVersion: number; name?: string; autosave?: boolean },
  ): Promise<DesignSaveResult> {
    const design = await this.owned(userId, id);
    if (design.version !== input.baseVersion) {
      throw new ConflictException({
        code: 'VERSION_CONFLICT',
        message: 'This design was changed elsewhere. Reload to continue.',
        details: { currentVersion: design.version },
      });
    }
    const parsed = SceneDocumentSchema.safeParse(input.scene);
    if (!parsed.success) {
      throw new BadRequestException({
        code: 'SCENE_INVALID',
        message: 'The scene document is not valid.',
        details: parsed.error.issues.slice(0, 10),
      });
    }
    const scene = parsed.data;
    if (scene.roomId !== design.roomId)
      throw new BadRequestException({
        code: 'SCENE_ROOM_MISMATCH',
        message: 'Scene belongs to a different room.',
      });

    const room = await this.prisma.room.findUniqueOrThrow({ where: { id: design.roomId } });
    const roomDoc = RoomDocumentSchema.parse(room.document);
    const previous = surfaceReferences(SceneDocumentSchema.parse(design.scene), roomDoc);
    const refs = surfaceReferences(scene, roomDoc).filter((ref) => {
      const old = previous.find(
        (r) => r.target === ref.target && r.wallIndex === ref.wallIndex && r.structureId === ref.structureId,
      );
      return JSON.stringify(old?.material) !== JSON.stringify(ref.material);
    });
    const surfaceRows = await this.prisma.product.findMany({
      where: { id: { in: refs.flatMap((r) => r.material.productId ? [r.material.productId] : []) } },
      include: { surface: true },
    });
    for (const ref of refs) {
      if (!ref.material.productId) continue;
      const p = surfaceRows.find((p) => p.id === ref.material.productId);
      if (
        !p ||
        p.status !== 'ACTIVE' ||
        p.deletedAt ||
        p.kind !== 'SURFACE' ||
        !p.surface?.targets.includes(ref.target)
      )
        throw new UnprocessableEntityException({
          code: 'SURFACE_PRODUCT_INVALID',
          field: ref.target,
          message: 'Choose an active surface product for this target.',
        });
    }
    // Task 50-A: a door/window product fitted into an opening must be an active product of the
    // opening's own type. Like surfaces, only refs that changed are checked, so a design whose
    // door product was later delisted still saves (it shows as unpriced instead).
    const previousOpenings = openingProductRefs(SceneDocumentSchema.parse(design.scene), roomDoc);
    const openingRefs = openingProductRefs(scene, roomDoc).filter((ref) => {
      const old = previousOpenings.find((r) => r.openingId === ref.openingId);
      return old?.productId !== ref.productId || old?.variantId !== ref.variantId;
    });
    if (openingRefs.length) {
      const types = new Map(roomOpenings(roomDoc).map((o) => [o.id, o.type]));
      const openingRows = await this.prisma.product.findMany({
        where: { id: { in: openingRefs.map((r) => r.productId) } },
        include: { opening: true, variants: { select: { id: true } } },
      });
      for (const ref of openingRefs) {
        const p = openingRows.find((row) => row.id === ref.productId);
        if (
          !p ||
          p.status !== 'ACTIVE' ||
          p.deletedAt ||
          p.opening?.openingType !== types.get(ref.openingId) ||
          (ref.variantId && !p.variants.some((v) => v.id === ref.variantId))
        )
          throw new UnprocessableEntityException({
            code: 'OPENING_PRODUCT_INVALID',
            field: ref.openingId,
            message: 'Choose an active door or window product of the same type for this opening.',
          });
      }
    }
    await this.entitlements.assertUser(userId, 'design.place', scene.items.length); // FR-SUB-10 placement quota
    const { validation, cost, dims } = await this.evaluate(design.roomId, scene);
    if (!validation.ok) {
      throw new BadRequestException({
        code: 'PLACEMENT_BLOCKED',
        message: validation.issues.find((i) => i.severity === 'BLOCK')!.message,
        details: validation,
      });
    }

    // FR-REC-06: log newly placed products (diff against the previous scene).
    const before = new Set(SceneDocumentSchema.parse(design.scene).items.map((i) => i.id));
    const newlyPlaced = scene.items.filter((i) => !before.has(i.id) && dims.has(i.productId));

    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.design.update({
        where: { id },
        data: {
          scene: scene as unknown as Prisma.InputJsonValue,
          version: { increment: 1 },
          itemCount: scene.items.length,
          ...(input.name ? { name: input.name } : {}),
        },
      });
      if (newlyPlaced.length > 0) {
        await tx.interactionEvent.createMany({
          data: newlyPlaced.map((i) => ({
            userId,
            productId: i.productId,
            type: InteractionType.PLACE,
            metadata: { designId: id, autosave: Boolean(input.autosave) },
          })),
        });
        await tx.product.updateMany({
          where: { id: { in: [...new Set(newlyPlaced.map((i) => i.productId))] } },
          data: { placeCount: { increment: 1 } },
        });
      }
      return row;
    });
    return { ...this.view(updated), validation, cost };
  }

  /** Dry run for the editor when it wants the server's opinion without persisting (e.g. before an inquiry). */
  async check(
    userId: string,
    id: string,
    scene: unknown,
  ): Promise<{ validation: ValidationResult; cost: CostSummary }> {
    const design = await this.owned(userId, id);
    const parsed = SceneDocumentSchema.parse(scene);
    const { validation, cost } = await this.evaluate(design.roomId, parsed);
    return { validation, cost };
  }

  async rename(userId: string, id: string, name: string): Promise<DesignView> {
    await this.owned(userId, id);
    return this.view(await this.prisma.design.update({ where: { id }, data: { name } }));
  }

  async duplicate(userId: string, id: string): Promise<DesignView> {
    const design = await this.owned(userId, id);
    await this.entitlements.assertUser(userId, 'design.create');
    const copy = await this.prisma.design.create({
      data: {
        userId,
        roomId: design.roomId,
        name: `${design.name} (kopya)`,
        scene: design.scene as Prisma.InputJsonValue,
        itemCount: design.itemCount,
      },
    });
    return this.view(copy);
  }

  async remove(userId: string, id: string): Promise<void> {
    await this.owned(userId, id);
    await this.prisma.design.update({ where: { id }, data: { deletedAt: new Date() } });
  }

  // ───────────────────────── internals ─────────────────────────

  /** Catalog snapshot for the products in a scene: dimensions for validation, prices for the summary. */
  async catalogFor(
    scene: SceneDocument,
    productFilter?: ReadonlySet<string>,
  ): Promise<{ dims: Map<string, ProductDims>; priced: Map<string, PricedProduct> }> {
    // Every product the scene refers to (items, surfaces, fitted doors/windows), narrowed to
    // `productFilter` when one is given (a public share shows published products only).
    const ids = [
      ...new Set([
        ...scene.items.map((i) => i.productId),
        ...surfaceProductIds(scene),
        ...openingProductIds(scene),
      ]),
    ].filter((id) => !productFilter || productFilter.has(id));
    const rows = ids.length
      ? await this.prisma.product.findMany({
          where: { id: { in: ids }, deletedAt: null },
          include: {
            surface: true,
            opening: true,
            vendor: { select: { id: true, slug: true, companyName: true } },
            category: { select: { slug: true } },
            variants: { select: { id: true, name: true, priceDelta: true } },
            assets: { where: { isCurrent: true, status: 'VALIDATED' }, select: { glbUrl: true, heightMap: true, boundsWidth: true, boundsDepth: true, boundsHeight: true }, take: 1 },
          },
        })
      : [];
    const dims = new Map<string, ProductDims>();
    const priced = new Map<string, PricedProduct>();
    for (const p of rows) {
      const size = geometricSize({ ...p, asset: p.assets[0] });
      dims.set(p.id, {
        productId: p.id,
        ...size,
        anchorType: p.anchorType,
        categorySlug: p.category.slug,
        heightMap: p.assets[0]?.heightMap as ProductDims['heightMap'],
      });
      priced.set(p.id, {
        surface: p.kind === 'SURFACE' && p.status === 'ACTIVE' ? p.surface ?? undefined : undefined,
        opening:
          p.status === 'ACTIVE' && p.opening ? { openingType: p.opening.openingType } : undefined,
        productId: p.id,
        name: p.name,
        price: Number(p.price),
        currency: p.currency,
        vendor: p.vendor,
        variants: p.variants.map((v) => ({
          id: v.id,
          name: v.name,
          priceDelta: Number(v.priceDelta),
        })),
      });
    }
    return { dims, priced };
  }

  async evaluate(roomId: string, scene: SceneDocument, productFilter?: ReadonlySet<string>) {
    const room = await this.prisma.room.findUniqueOrThrow({ where: { id: roomId } });
    const roomDoc = RoomDocumentSchema.parse(room.document);
    const { dims, priced } = await this.catalogFor(scene, productFilter);
    const validation = validateScene(roomDoc, scene, dims);
    const cost = summarizeCost(scene, priced, roomDoc);
    return { validation, cost, dims };
  }

  private async owned(userId: string, id: string): Promise<Design> {
    const design = await this.prisma.design.findFirst({ where: { id, userId, deletedAt: null } });
    if (!design) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Design not found.' });
    return design;
  }

  private view(d: Design): DesignView {
    return {
      id: d.id,
      roomId: d.roomId,
      name: d.name,
      version: d.version,
      itemCount: d.itemCount,
      thumbnailUrl: d.thumbnailUrl,
      scene: SceneDocumentSchema.parse(d.scene),
      createdAt: d.createdAt.toISOString(),
      updatedAt: d.updatedAt.toISOString(),
    };
  }
}
