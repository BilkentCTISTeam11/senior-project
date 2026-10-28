import { publicContactPrefs } from '../catalog/contact-prefs';
import { hasRequiredGeometry, isObjectProduct } from '../catalog/object-product';
import { PLACEMENT_CATEGORY_SELECT } from '../catalog/placement';
import { assembleRecess } from '../catalog/recess';
import { AppConfigService } from '../config/app-config.service';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  NotFoundException,
} from '@nestjs/common';
import {
  emptyScene,
  RoomDocumentSchema,
  type SceneDocument,
  SceneDocumentSchema,
} from '@keyif/scene-schema';
import {
  type CostSummary,
  productPlacement,
  type RecessResolution,
  productDimsOf,
  recessFieldsOf,
  previousAnchorsOf,
  previousSurfaceBindingsOf,
  type PricedProduct,
  type ProductDims,
  summarizeCost,
  validateScene,
  type ValidationResult,
} from '@keyif/scene-engine';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { type Design, InteractionType, type Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';

/** CV2-09a1 per-product recess metadata, server-derived from catalogue data only; never client authority. */
export interface ProductRecessFields extends RecessResolution {
  acceptsRecessed: boolean;
  recessShape: string | null;
  recessAssetId: string | null;
  recessAssetVersion: number | null;
}

/** Issues echoed in a `PLACEMENT_BLOCKED` body before it is truncated (as `SCENE_INVALID` truncates its list). */
export const PLACEMENT_BLOCKED_MAX_ISSUES = 10;

/**
 * Response body only, never `validateScene` output: the full validation while it is small (the body is
 * unchanged for every ordinary refusal), otherwise the first BLOCKs plus the total count, so a crafted
 * scene cannot turn a small request into a megabyte-sized refusal.
 */
export function blockedDetails(validation: ValidationResult):
  | ValidationResult
  | { ok: false; issues: ValidationResult['issues']; clearances: []; issueCount: number; truncated: true } {
  if (validation.issues.length <= PLACEMENT_BLOCKED_MAX_ISSUES) return validation;
  const blocks = validation.issues.filter((i) => i.severity === 'BLOCK');
  const rest = validation.issues.filter((i) => i.severity !== 'BLOCK');
  return {
    ok: false,
    issues: [...blocks, ...rest].slice(0, PLACEMENT_BLOCKED_MAX_ISSUES),
    clearances: [],
    issueCount: validation.issues.length,
    truncated: true,
  };
}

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
    private readonly config: AppConfigService,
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
    // The stored scene is its own baseline: a rule narrowed since the save only warns (CV2-07a C1).
    const { validation, cost } = await this.evaluate(design.roomId, scene, scene);
    return { ...this.view(design), validation, cost: await this.withInquiryFlags(cost) };
  }

  /**
   * CV2-05g F15: tells the design-inquiry screens which vendors of the design take new inquiries, so a vendor with
   * `inquiry=false` can be skipped up front (the server still refuses it with INQUIRY_DISABLED). Only the read
   * endpoint carries it; a save does not pay for the extra query. Absent or non-boolean prefs mean "on".
   */
  private async withInquiryFlags(cost: CostSummary): Promise<CostSummary> {
    if (!cost.vendors.length) return cost;
    const rows = await this.prisma.vendorProfile.findMany({
      where: { id: { in: cost.vendors.map((v) => v.vendorId) } },
      select: { id: true, contactPrefs: true },
    });
    const accepts = new Map(rows.map((r) => [r.id, publicContactPrefs(r.contactPrefs).inquiry]));
    return { ...cost, vendors: cost.vendors.map((v) => Object.assign({}, v, { acceptsInquiries: accepts.get(v.vendorId) ?? true })) };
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

    await this.entitlements.assertUser(userId, 'design.place', scene.items.length); // FR-SUB-10 placement quota
    // C1: an item kept with its stored product and anchor stays saveable after a rule narrowed.
    const previous = SceneDocumentSchema.parse(design.scene);
    const { validation, cost, dims } = await this.evaluate(design.roomId, scene, previous);
    if (!validation.ok) {
      throw new BadRequestException({
        code: 'PLACEMENT_BLOCKED',
        message: validation.issues.find((i) => i.severity === 'BLOCK')!.message,
        details: blockedDetails(validation),
      });
    }

    // FR-REC-06: log newly placed products (diff against the previous scene).
    const before = new Set(previous.items.map((i) => i.id));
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
    const stored = SceneDocumentSchema.parse(design.scene);
    const { validation, cost } = await this.evaluate(design.roomId, parsed, stored);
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

  /**
   * Catalog snapshot for the products in a scene: dimensions for validation, prices for the summary.
   * `dims` carries the CV2-09a1 resolved recess fields (inert 0 / false / null while `RECESS_ENABLED` is
   * off) built by the shared `productDimsOf`; `recess` is the same slice per product, derived from `dims`.
   */
  async catalogFor(scene: SceneDocument): Promise<{
    dims: Map<string, ProductDims>;
    priced: Map<string, PricedProduct>;
    recess: Map<string, ProductRecessFields>;
  }> {
    const recessOn = this.config.get('RECESS_ENABLED');
    const ids = [...new Set(scene.items.map((i) => i.productId))];
    const rows = ids.length
      ? await this.prisma.product.findMany({
          where: { kind: 'OBJECT', id: { in: ids }, deletedAt: null },
          include: {
            vendor: { select: { id: true, slug: true, companyName: true } },
            category: { select: PLACEMENT_CATEGORY_SELECT },
            variants: { select: { id: true, name: true, priceDelta: true } },
            assets: { where: { isCurrent: true, status: 'VALIDATED' }, select: { id: true, version: true, isCurrent: true, status: true, glbUrl: true, heightMap: true, boundsWidth: true, boundsDepth: true, boundsHeight: true, recessDepth: true, recessShape: true }, orderBy: { version: 'desc' }, take: 1 },
          },
        })
      : [];
    const dims = new Map<string, ProductDims>();
    const priced = new Map<string, PricedProduct>();
    const recess = new Map<string, ProductRecessFields>();
    for (const p of rows) {
      if (!isObjectProduct(p) || !hasRequiredGeometry(p)) continue;
      const placement = productPlacement(p, p.category.placementRule);
      const { currentValidated, ...resolved } = assembleRecess({ enabled: recessOn, isBundle: p.isBundle, rule: p.category.placementRule, assets: p.assets });
      // The one mapping to engine dims, shared with the web editor (`productDimsOf`). The query already
      // returns only the strict current VALIDATED row, so it is both the geometry and the recess source.
      const entry = productDimsOf({
        id: p.id,
        width: p.width,
        depth: p.depth,
        height: p.height,
        anchorType: p.anchorType,
        allowedAnchors: placement.allowedAnchors,
        carriesItems: placement.carriesItems,
        categorySlug: p.category.slug,
        asset: p.assets[0],
        acceptsRecessed: placement.acceptsRecessed,
        resolvedRecessDepth: resolved.resolvedRecessDepth,
        recessEligible: resolved.recessEligible,
        recessPlacementReason: resolved.recessPlacementReason,
        currentValidatedAsset: currentValidated,
      });
      dims.set(p.id, entry);
      recess.set(p.id, recessFieldsOf(entry));
      priced.set(p.id, {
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
    return { dims, priced, recess };
  }

  /** `stored` is the design as saved now; its (productId, anchor) per item is the compat baseline. */
  private async evaluate(roomId: string, scene: SceneDocument, stored: SceneDocument) {
    const room = await this.prisma.room.findUniqueOrThrow({ where: { id: roomId } });
    const roomDoc = RoomDocumentSchema.parse(room.document);
    const { dims, priced } = await this.catalogFor(scene);
    const validation = validateScene(roomDoc, scene, dims, {
      previousAnchors: previousAnchorsOf(stored),
      previousSurfaceBindings: previousSurfaceBindingsOf(stored),
    });
    const cost = summarizeCost(scene, priced);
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
