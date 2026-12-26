import { ConflictException, Injectable, NotFoundException, UnprocessableEntityException } from '@nestjs/common';
import {
  STORAGE_MODULE_TYPES,
  externalProductId,
  hasUnknownDesignZone,
  requiredSceneCapabilities,
  RoomDocumentSchema,
  SCENE_CAPABILITIES,
  type SceneCapability,
  type SceneDocument,
  SceneDocumentSchema,
} from '@keyif/scene-schema';
import { countedPlacements, electricalForCopy, filterSceneItems, isExternalItem, surfaceProductIds, withSnappedLayer } from '@keyif/scene-engine';
import { randomUUID } from 'node:crypto';
import { ProductsService } from '../catalog/products.service';
import { AppConfigService } from '../config/app-config.service';
import { ConfigLinesService } from '../config-lines/config-lines.service';
import { PLATFORM_SHARE_PRODUCT } from '../config-lines/template-visibility';
import { EntitlementsService } from '../entitlements/entitlements.service';
import { type Prisma } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { DesignsService } from '../rooms/designs.service';
import { RoomsService } from '../rooms/rooms.service';
import { hashToken, newToken, toPublicDesign, toPublicRoom } from './sharing.views';
import { PUBLIC_VENDOR_INPUT } from '../catalog/public-where';

const DAY = 86_400_000;
const missing = () =>
  new NotFoundException({ code: 'NOT_FOUND', message: 'Sharing resource not found.' });
const liveDesign = { deletedAt: null, room: { deletedAt: null } };

/** M9-4 P1c: a design copy owes nothing to the original account's matcher runs: its matcher items become ordinary placements. */
export function demoteMatchOrigin<S extends SceneDocument>(scene: S): S {
  return { ...scene, items: scene.items.map((item) => (item.origin === 'MATCH' ? { ...item, origin: 'MANUAL' as const } : item)) };
}

/**
 * PRO-V1-8: the off-platform items under new random ids, equal ones staying equal, so neither a visitor nor the owner of a copy learns the id
 * of the designer's row. The same scene object without such items.
 */
export function withFreshExternalIds<S extends SceneDocument>(scene: S): S {
  if (!scene.items.some(isExternalItem)) return scene;
  const fresh = new Map<string, string>();
  const idOf = (id: string) => {
    if (!fresh.has(id)) fresh.set(id, externalProductId(randomUUID()));
    return fresh.get(id)!;
  };
  return { ...scene, items: scene.items.map((item) => (isExternalItem(item) ? { ...item, productId: idOf(item.productId) } : item)) };
}

@Injectable()
export class SharingService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly config: AppConfigService,
    private readonly products: ProductsService,
    private readonly designs: DesignsService,
    private readonly rooms: RoomsService,
    private readonly entitlements: EntitlementsService,
    private readonly configLines: ConfigLinesService,
  ) {}

  private async owned(db: Prisma.TransactionClient, userId: string, id: string) {
    const design = await db.design.findFirst({ where: { id, userId, ...liveDesign } });
    if (!design) throw missing();
    return design;
  }

  private async lockDesign(tx: Prisma.TransactionClient, userId: string, id: string) {
    await tx.$queryRaw`SELECT id FROM designs WHERE id = ${id} AND user_id = ${userId} FOR UPDATE`;
    return this.owned(tx, userId, id);
  }

  async createShare(userId: string, designId: string, expiresInDays?: number) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockDesign(tx, userId, designId);
      const now = new Date();
      const count = await tx.designShare.count({
        where: { designId, revokedAt: null, OR: [{ expiresAt: null }, { expiresAt: { gt: now } }] },
      });
      if (count >= 20)
        throw new ConflictException({
          code: 'SHARE_LIMIT',
          message: 'This design already has 20 active shares.',
        });
      const token = newToken();
      const share = await tx.designShare.create({
        data: {
          designId,
          createdById: userId,
          tokenHash: hashToken(token),
          createdAt: now,
          expiresAt:
            expiresInDays === undefined ? null : new Date(now.getTime() + expiresInDays * DAY),
        },
      });
      return {
        id: share.id,
        token,
        url: `${this.config.webUrl.replace(/\/$/, '')}/share/${token}`,
        createdAt: share.createdAt.toISOString(),
        expiresAt: share.expiresAt?.toISOString() ?? null,
      };
    });
  }

  async listShares(userId: string, designId: string) {
    await this.owned(this.prisma, userId, designId);
    const rows = await this.prisma.designShare.findMany({
      where: { designId },
      orderBy: { createdAt: 'desc' },
    });
    const now = new Date();
    return rows.map((s) => ({
      id: s.id,
      createdAt: s.createdAt.toISOString(),
      expiresAt: s.expiresAt?.toISOString() ?? null,
      revokedAt: s.revokedAt?.toISOString() ?? null,
      active: !s.revokedAt && (!s.expiresAt || s.expiresAt > now),
    }));
  }

  async revokeShare(userId: string, id: string) {
    const share = await this.prisma.designShare.findFirst({
      where: { id, design: { userId, ...liveDesign } },
    });
    if (!share) throw missing();
    await this.prisma.designShare.updateMany({
      where: { id, revokedAt: null },
      data: { revokedAt: new Date() },
    });
  }

  async publicShare(token: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(token)) throw missing();
    const share = await this.prisma.designShare.findFirst({
      where: {
        tokenHash: hashToken(token),
        revokedAt: null,
        OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
        design: liveDesign,
      },
      include: { design: { include: { room: true } } },
    });
    if (!share) throw missing();
    const storedScene = SceneDocumentSchema.parse(share.design.scene);
    // Surface materials (floor/wall/ceiling `MaterialRef.productId`) are priced on the share too (owner-approved 2026-11-07):
    // same allow-list below as for items; `shareView` then prices only the ids in `publishedIds` (CV2-18 follow-up).
    const ids = [...new Set([...storedScene.items.filter((i) => !isExternalItem(i)).map((i) => i.productId), ...surfaceProductIds(storedScene)])];
    const published = await this.prisma.product.findMany({
      // takenDownAt: an admin takedown also removes the product from an already shared link (same rule as PUBLIC_WHERE).
      // CV3-01b §3.3 (third allow-list place): a platform template product of a non-DRAFT line, keyed on the binding.
      where: {
        // S5: a test listing is not priced on a share either (vendor `isTest` is in PUBLIC_VENDOR_INPUT).
        id: { in: ids }, status: 'ACTIVE', deletedAt: null, takenDownAt: null, isTestListing: false,
        OR: [{ vendor: PUBLIC_VENDOR_INPUT }, PLATFORM_SHARE_PRODUCT],
      },
      select: { id: true },
    });
    const publishedIds = new Set(published.map((p) => p.id));
    // CV3-03 §7 (m7): run poses are derived with the room and the whole scene **before** the published-products filter,
    // so the share shows exactly what the owner sees (the WALL top uses every member, published or not). One catalogue
    // load, the room already read, cost only (03b review m2, security 3).
    // PRO-V1-8: an off-platform item stays as a box of its size; its name, price and row id are never sent (`shareView` reads no such row).
    const { scene, cost: { external: _external, ...cost } } = await this.designs.shareView(share.designId, storedScene, share.design.room.document, publishedIds);
    // Published products only; a removed module takes its slot guests along and an emptied run goes too (CV3-01a).
    // MOD-1b §6.1: and only the composition records of ACTIVE systems (the others' members stay as plain items), so an
    // anonymous viewer never learns a non-public system id.
    // S1-01 (owner 2026-12-08): saved cameras are the author's own views; an anonymous viewer gets none (no `cameras` key).
    // PRO-V2-12: nor the electrical points, which are for the owner and whoever gets a copy.
    const { cameras: _cameras, electrical: _electrical, ...forVisitors } = await this.activeCompositionsOnly(
      filterSceneItems(scene, (i) => publishedIds.has(i.productId) || isExternalItem(i)),
    );
    const shown = withFreshExternalIds(forVisitors);
    const products = await this.products.editorBatch(published.map((p) => p.id), { placement: 'saved' });
    // CV3-01b §5: the pinned revisions and line catalogues the shown configured items need (the viewer has no account).
    const config = await this.configLines.sceneReads(shown.items, products);
    return {
      design: { ...toPublicDesign(share.design, cost), scene: shown },
      room: toPublicRoom(share.design.room),
      products,
      configRevisions: config.revisions,
      configLines: config.lines,
      // Review C2: the share view lists configured modules (as the editor does) only while custom furniture is on.
      // MOD-1a: the share view ignores `compositions` until MOD-3 (members render as plain items); MOD-1b keeps only the
      // records of ACTIVE systems.
      features: {
        customFurniture: this.config.get('CUSTOM_FURNITURE_ENABLED'),
        customStorage: this.config.get('CUSTOM_STORAGE_ENABLED'),
        modular: this.config.get('MODULAR_ENABLED'),
        itemParams: this.config.get('ITEM_PARAMS_ENABLED'),
        curtainLayers: this.config.get('CURTAIN_LAYERS_ENABLED'),
        skirting: this.config.get('SKIRTING_ENABLED'),
        materialColor: this.config.get('MATERIAL_COLOR_ENABLED'),
        designZones: this.config.get('DESIGN_ZONES_ENABLED'),
        designWalls: this.config.get('DESIGN_WALLS_ENABLED'),
        designOpenings: this.config.get('DESIGN_OPENINGS_ENABLED'),
      },
    };
  }

  /**
   * MOD-1b §6.1: drops every composition record whose system is not ACTIVE (unknown, DRAFT or HIDDEN) and strips the
   * `compositionId` of its members, which stay as plain items. One indexed lookup, only for scenes holding compositions.
   */
  private async activeCompositionsOnly<S extends Pick<SceneDocument, 'items' | 'compositions'>>(scene: S): Promise<S> {
    const comps = scene.compositions ?? [];
    if (!comps.length && !scene.items.some((item) => item.compositionId !== undefined)) return scene;
    const ids = [...new Set(comps.map((c) => c.systemId))];
    const active = new Set(
      ids.length
        ? (await this.prisma.modularSystem.findMany({ where: { id: { in: ids }, status: 'ACTIVE' }, select: { id: true } })).map((s) => s.id)
        : [],
    );
    const kept = comps.filter((c) => active.has(c.systemId));
    const keptIds = new Set(kept.map((c) => c.id));
    const items = scene.items.map((item) => {
      if (item.compositionId === undefined || keptIds.has(item.compositionId)) return item;
      const { compositionId: _compositionId, ...rest } = item;
      return rest;
    });
    const { compositions: _compositions, ...rest } = scene;
    return { ...rest, items, ...(kept.length ? { compositions: kept } : {}) } as S;
  }

  /**
   * CV3-01a-2 (S-F5), MOD-1a §5: while a gated feature is off, its content does not spread into other accounts through a
   * copy (422 `FEATURE_DISABLED {feature}`). One explicit check per capability, keyed by `SceneCapability` so a new one
   * without a check does not compile.
   */
  private async assertCopyFeatures(tx: Prisma.TransactionClient, scene: SceneDocument): Promise<void> {
    const needs = new Set(requiredSceneCapabilities(scene));
    const refusals: Record<SceneCapability, { flag: boolean; uses: () => Promise<boolean>; message: string }> = {
      // CV3-01b §6.2 / review S7: a configurable template product is custom furniture even as a plain item.
      'custom-furniture-v1': {
        flag: this.config.get('CUSTOM_FURNITURE_ENABLED'),
        uses: async () =>
          needs.has('custom-furniture-v1') ||
          (scene.items.length > 0 &&
            (await tx.productConfigTemplate.count({ where: { productId: { in: [...new Set(scene.items.map((i) => i.productId))] } } })) > 0),
        message: 'This design uses custom furniture, which is not available yet.',
      },
      // CV3-04: worktops imply `custom-furniture-v1`, so the entry above already refuses them; kept for the key.
      'custom-furniture-v2': {
        flag: this.config.get('CUSTOM_FURNITURE_ENABLED'),
        uses: async () => needs.has('custom-furniture-v2'),
        message: 'This design uses custom furniture, which is not available yet.',
      },
      // CV3-09: storage content (an interior, or a storage template item) does not spread into other accounts while storage is off.
      'custom-furniture-v3': {
        flag: this.config.get('CUSTOM_STORAGE_ENABLED'),
        uses: async () =>
          needs.has('custom-furniture-v3') ||
          (scene.items.length > 0 &&
            (await tx.productConfigTemplate.count({ where: { productId: { in: [...new Set(scene.items.map((i) => i.productId))] }, moduleType: { in: [...STORAGE_MODULE_TYPES] } } })) > 0),
        message: 'This design uses storage systems, which are not available yet.',
      },
      'modular-v1': {
        flag: this.config.get('MODULAR_ENABLED'),
        uses: async () => needs.has('modular-v1'),
        message: 'This design uses modular furniture, which is not available yet.',
      },
      // MOD-7 7b: free members imply `modular-v1`, so the entry above already refuses them; kept for the key.
      'modular-v2': {
        flag: this.config.get('MODULAR_ENABLED'),
        uses: async () => needs.has('modular-v2'),
        message: 'This design uses modular furniture, which is not available yet.',
      },
      // CV2-04g: a recessed ceiling spot copies like any spot (it renders as a flush spot while the flag is off), so a copy is
      // never refused for it; the capability only guards stale clients on write (`DesignsService.assertRecessCeilingCapability`).
      'recess-ceiling-v1': { flag: this.config.get('RECESS_ENABLED'), uses: async () => false, message: 'This design uses recessed ceiling spots, which are not available yet.' },
      // CV2-16e0a: one flag for both keys.
      'item-params-v1': {
        flag: this.config.get('ITEM_PARAMS_ENABLED'),
        uses: async () => needs.has('item-params-v1'),
        message: 'This design uses resizable items, which are not available yet.',
      },
      'item-host-v1': {
        flag: this.config.get('ITEM_PARAMS_ENABLED'),
        uses: async () => needs.has('item-host-v1'),
        message: 'This design uses bound items, which are not available yet.',
      },
      // CV2-21: layered curtain rails.
      'curtain-layers-v1': {
        flag: this.config.get('CURTAIN_LAYERS_ENABLED'),
        uses: async () => needs.has('curtain-layers-v1'),
        message: 'This design uses layered curtain rails, which are not available yet.',
      },
      // CV2-25a1: skirting presets (profile, material product, match floor, per-wall overrides).
      'skirting-v1': {
        flag: this.config.get('SKIRTING_ENABLED'),
        uses: async () => needs.has('skirting-v1'),
        message: 'This design uses skirting presets, which are not available yet.',
      },
      // LV-8 ADR-1: free colours (`colorHex` on a floor, wall, ceiling, structure finish or baseboard).
      'material-color-v1': {
        flag: this.config.get('MATERIAL_COLOR_ENABLED'),
        uses: async () => needs.has('material-color-v1'),
        message: 'This design uses free colours, which are not available yet.',
      },
      // LV-8 ADR-1 stage 1b: the design layer, one entry per family (a copy carries `designZones` unchanged, wall ids included).
      'design-zones-v1': {
        flag: this.config.get('DESIGN_ZONES_ENABLED'),
        uses: async () => needs.has('design-zones-v1'),
        message: 'This design uses floor zones, ceiling zones or ceiling presets, which are not available yet.',
      },
      'design-walls-v1': {
        flag: this.config.get('DESIGN_WALLS_ENABLED'),
        uses: async () => needs.has('design-walls-v1'),
        message: 'This design uses wall zones, new walls or joinery, which are not available yet.',
      },
      'design-openings-v1': {
        flag: this.config.get('DESIGN_OPENINGS_ENABLED'),
        uses: async () => needs.has('design-openings-v1'),
        message: 'This design uses ceiling openings or designed openings, which are not available yet.',
      },
      // LV-8f-4: designed frame-only wall openings (the share view always renders stored ones; a copy needs the flag).
      'design-wall-openings-v1': {
        flag: this.config.get('DESIGN_WALL_OPENINGS_ENABLED'),
        uses: async () => needs.has('design-wall-openings-v1'),
        message: 'This design uses designed wall openings, which are not available yet.',
      },
      // 66-E E1: a folded guest does not spread into other accounts while draped bedding is off; a draped guest copies like any bedding
      // (it renders flat while the flag is off), so `bedding-drape-v1` is never refused (the capability only guards stale clients on write).
      'bedding-fold-v1': {
        flag: this.config.get('BEDDING_DRAPE_ENABLED'),
        uses: async () => needs.has('bedding-fold-v1'),
        message: 'This design uses folded bedding, which is not available yet.',
      },
      'bedding-drape-v1': { flag: this.config.get('BEDDING_DRAPE_ENABLED'), uses: async () => false, message: 'This design uses draped bedding, which is not available yet.' },
      // M9-4 P1c: items the scan-to-editor matcher placed do not spread into other accounts while the matcher is off.
      'match-origin-v1': {
        flag: this.config.get('ROOM_MATCH_ENABLED'),
        uses: async () => needs.has('match-origin-v1'),
        message: 'This design uses scanned-object matches, which are not available yet.',
      },
      // CV3-09s: guests on the lower shelves of storage modules do not spread into other accounts while storage is off.
      'storage-shelf-v1': {
        flag: this.config.get('CUSTOM_STORAGE_ENABLED'),
        uses: async () => needs.has('storage-shelf-v1'),
        message: 'This design uses items on storage shelves, which are not available yet.',
      },
      // CV3-10: wall panels, niches and the built-in LED switch do not spread into other accounts while the flag is off.
      'wall-treatments-v1': {
        flag: this.config.get('WALL_TREATMENTS_ENABLED'),
        uses: async () => needs.has('wall-treatments-v1'),
        message: 'This design uses wall panels, niches or built-in LED, which are not available yet.',
      },
      // S1-01 (spec §3): saved cameras are the author's views; `claim` strips `cameras` from the copy before this check, so a copy is
      // never refused for them (kept for the key).
      'saved-cameras-v1': {
        flag: this.config.get('SAVED_CAMERAS_ENABLED'),
        uses: async () => false,
        message: 'This design uses saved cameras, which are not available yet.',
      },
      'saved-cameras-v2': {
        flag: this.config.get('SAVED_CAMERAS_ENABLED'),
        uses: async () => false,
        message: 'This design uses saved cameras, which are not available yet.',
      },
      // PRO-V1-8: the copy gets the boxes under new ids, without a row behind them.
      'external-products-v1': {
        flag: this.config.get('EXTERNAL_PRODUCTS_ENABLED'),
        uses: async () => needs.has('external-products-v1'),
        message: 'This design uses off-platform products, which are not available yet.',
      },
      // PRO-V2-12: electrical points do not spread into other accounts while the flag is off.
      'electrical-points-v1': {
        flag: this.config.get('ELECTRICAL_PLAN_ENABLED'),
        uses: async () => needs.has('electrical-points-v1'),
        message: 'This design uses electrical points, which are not available yet.',
      },
      // S7-02 (Işık-2): light profile selection.
      'light-profiles-v1': {
        flag: this.config.get('LIGHT_PROFILES_ENABLED'),
        uses: async () => needs.has('light-profiles-v1'),
        message: 'This design uses light profiles, which are not available yet.',
      },
      // CV3-11: built-in light lines, stair lights and niche lighting extras do not spread into other accounts while the flag is off.
      'light-lines-v1': {
        flag: this.config.get('LIGHT_LINES_ENABLED'),
        uses: async () => needs.has('light-lines-v1'),
        message: 'This design uses built-in light lines, which are not available yet.',
      },
    };
    for (const feature of SCENE_CAPABILITIES) {
      const { flag, uses, message } = refusals[feature];
      if (!flag && (await uses()))
        throw new UnprocessableEntityException({ code: 'FEATURE_DISABLED', message, details: { feature } });
    }
    // ADR §5.5: a layer entry of a kind this build does not know is not copied (it could not be shown or edited here).
    if (hasUnknownDesignZone(scene))
      throw new UnprocessableEntityException({
        code: 'FEATURE_DISABLED',
        message: 'This design uses features this version cannot copy yet.',
        details: { feature: 'design-zones-future' },
      });
  }

  async createInvite(userId: string, designId: string) {
    return this.prisma.$transaction(async (tx) => {
      await this.lockDesign(tx, userId, designId);
      const now = new Date();
      const count = await tx.designCopyInvite.count({
        where: { designId, usedAt: null, expiresAt: { gt: now } },
      });
      if (count >= 20)
        throw new ConflictException({
          code: 'INVITE_LIMIT',
          message: 'This design already has 20 active invites.',
        });
      const code = newToken();
      const invite = await tx.designCopyInvite.create({
        data: {
          designId,
          createdById: userId,
          codeHash: hashToken(code),
          createdAt: now,
          expiresAt: new Date(now.getTime() + 7 * DAY),
        },
      });
      return {
        id: invite.id,
        code,
        url: `${this.config.webUrl.replace(/\/$/, '')}/invite/${code}`,
        expiresAt: invite.expiresAt.toISOString(),
      };
    });
  }

  async listInvites(userId: string, designId: string) {
    await this.owned(this.prisma, userId, designId);
    const rows = await this.prisma.designCopyInvite.findMany({
      where: { designId },
      orderBy: { createdAt: 'desc' },
    });
    const now = new Date();
    return rows.map((s) => ({
      id: s.id,
      createdAt: s.createdAt.toISOString(),
      expiresAt: s.expiresAt.toISOString(),
      usedAt: s.usedAt?.toISOString() ?? null,
      active: !s.usedAt && s.expiresAt > now,
    }));
  }

  async revokeInvite(userId: string, id: string) {
    const invite = await this.prisma.designCopyInvite.findFirst({
      where: { id, design: { userId, ...liveDesign } },
    });
    if (!invite) throw missing();
    await this.prisma.designCopyInvite.updateMany({
      where: { id, usedAt: null, expiresAt: { gt: new Date() } },
      data: { expiresAt: new Date() },
    });
  }

  private async invite(db: Prisma.TransactionClient, code: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(code)) throw missing();
    const invite = await db.designCopyInvite.findFirst({
      where: {
        codeHash: hashToken(code),
        usedAt: null,
        expiresAt: { gt: new Date() },
        design: liveDesign,
      },
      include: { design: { include: { room: true } } },
    });
    if (!invite) throw missing();
    return invite;
  }

  async preview(code: string) {
    const invite = await this.invite(this.prisma, code);
    return {
      designName: invite.design.name,
      roomName: invite.design.room.name,
      itemCount: SceneDocumentSchema.parse(invite.design.scene).items.length,
      expiresAt: invite.expiresAt.toISOString(),
    };
  }

  async accept(userId: string, code: string) {
    if (!/^[A-Za-z0-9_-]{43}$/.test(code)) throw missing();
    return this.prisma.$transaction(async (tx) => {
      // Serialise claims of one invite and copies into one account before checking quotas.
      await tx.$queryRaw`SELECT id FROM design_copy_invites WHERE code_hash = ${hashToken(code)} FOR UPDATE`;
      const invite = await this.invite(tx, code);
      if (invite.design.userId === userId)
        throw new ConflictException({
          code: 'OWN_DESIGN',
          message: 'You already own this design.',
        });
      // The same lock mode as EntitlementsService.withUserLock (S-1): FOR NO KEY UPDATE serialises every user locker but,
      // unlike FOR UPDATE, does not conflict with the FOR KEY SHARE that a home or room insert of this user takes through
      // its foreign key (a concurrent home capture would otherwise deadlock, 40P01, against this claim).
      await tx.$queryRaw`SELECT id FROM users WHERE id = ${userId} FOR NO KEY UPDATE`;
      // LV-8e: a copy is a write path: the layer is snapped to 1 cm like a save.
      const copyRoom = RoomDocumentSchema.parse(invite.design.room.document); // raw-room: outline and wall ids, for the 1 cm snap
      // M9-4 P1c: a copy owes nothing to the original account's matcher runs: its matcher items become ordinary placements (and count toward the
      // recipient's plan quota like any other).
      // S1-01 (spec §3): a saved camera is the author's view, so the copy carries none (no `cameras` key at all).
      const { cameras: _cameras, ...copied } = SceneDocumentSchema.parse(invite.design.scene);
      // PRO-V2-12: the electrical points and links come along; a link to a scanned light cannot, because the copy has no scanned objects.
      const scene = electricalForCopy(withFreshExternalIds(demoteMatchOrigin(withSnappedLayer(copied, copyRoom.floorPolygon, copyRoom.walls))));
      await this.assertCopyFeatures(tx, scene);
      // S6 §4.5: the copy is one new room (under the user lock already held), one design unit and new placements (per room and in total).
      await this.entitlements.assertRoomCreate(userId, tx);
      await this.entitlements.assertUser(userId, 'design.create', tx);
      // raw-room: a copy keeps the room's facts (`copyDocument`, wall ids included); the layer travels in the scene and is merged where the copy is read
      const document = RoomDocumentSchema.parse(invite.design.room.document);
      // CV2-16c2: the copied design's default spots are exempt under the same room-based cap as a save.
      const placementCount = countedPlacements(scene, document);
      await this.entitlements.assertPlacements(userId, null, { before: 0, after: placementCount }, tx);
      const openingIds = new Map(document.openings.map((o) => [o.id, randomUUID()]));
      const room = await this.rooms.copyDocument(tx, userId, invite.design.room, openingIds);
      const design = await tx.design.create({
        data: {
          userId,
          roomId: room.id,
          homeId: room.homeId,
          name: invite.design.name,
          version: 1,
          itemCount: scene.items.length,
          placementCount,
          scene: {
            ...scene,
            roomId: room.id,
            openings: scene.openings
              .filter((o) => openingIds.has(o.openingId))
              .map((o) => ({ ...o, openingId: openingIds.get(o.openingId)! })),
          } as unknown as Prisma.InputJsonValue,
        },
      });
      const claim = await tx.designCopyInvite.updateMany({
        where: { id: invite.id, usedAt: null, expiresAt: { gt: new Date() } },
        data: { usedAt: new Date(), usedById: userId },
      });
      if (claim.count !== 1) throw missing();
      return { roomId: room.id, designId: design.id };
    });
  }
}
