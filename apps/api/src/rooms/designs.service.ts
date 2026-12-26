import { curtainSpecOf } from '../catalog/curtain-spec';
import { publicContactPrefs } from '../catalog/contact-prefs';
import { offered, placedInOwnDesigns, sceneProductIds } from '../catalog/held-products';
import { displayOnlyIds, isDisplayOnlyVendorSlug } from '../catalog/display-only';
import { assembleRecess } from '../catalog/recess';
import { drapeFieldsOf } from '../catalog/drape';
import { AppConfigService } from '../config/app-config.service';
import { loadCeilingExposure, loadStairCeilingRings } from './ceiling-exposure';
import { paramSpecOf } from '../catalog/param-spec';
import {
  BadRequestException,
  ConflictException,
  Injectable,
  Logger,
  NotFoundException,
  Optional,
  UnprocessableEntityException,
} from '@nestjs/common';
import { isDeepStrictEqual } from 'node:util';
import {
  emptyScene,
  externalProductId,
  externalProductUuid,
  isExternalProductId,
  isStorageModuleType,
  requiredSceneCapabilities,
  undeclarableSceneCapabilities,
  RoomDocumentSchema,
  SCENE_CAPABILITIES,
  type SceneCapability,
  type RoomDocument,
  type SceneDocument,
  SceneDocumentSchema,
} from '@keyif/scene-schema';
import {
  type CeilingExposure,
  type CeilingOpeningEnv,
  changedCompositions,
  changedCustomFurniture,
  compositionIssues,
  modularBaselineOf,
  type ModularCatalog,
  configReasonsOf,
  applyRunPoses,
  deriveRuns,
  runCostLinesOf,
  runParts,
  type RunCostLine,
  runMemoryOf,
  customFurnitureBaselineOf,
  runGeometryBaselineOf,
  RUN_ITEM_LIMIT,
  templateCatalogOf,
  templateIssues,
  templateRevisionPairs,
  type TemplateCatalog,
  countedPlacements,
  MATCH_PLACEMENT_CAP,
  MATCH_GUESTS_PER_HOST,
  type CostSummary,
  type FixtureDims,
  productPlacement,
  type RecessResolution,
  productDimsOf,
  recessedCeilingItemIds,
  drapedBeddingItemIds,
  recessFieldsOf,
  previousAnchorsOf,
  itemParamsBaselineOf,
  changedRailLayers,
  changedMaterialColor,
  changedDesignZoneFamilies,
  changedElectrical,
  electricalSaveIssue,
  withoutEmptyElectrical,
  changedLightLines,
  changedWallTreatments,
  designLayerIssues,
  designOf,
  effectiveRoom,
  withSnappedLayer,
  changedSkirting,
  previousSurfaceBindingsOf,
  previousOpeningProductsOf,
  type PricedProduct,
  type ProductDims,
  type ExternalProductFacts,
  type PricedExternalProduct,
  isExternalItem,
  stampExternalItems,
  summarizeCost,
  surfaceProductIds,
  surfaceReferences,
  openingProductRefs,
  openingProductIds,
  roomOpenings,
  validateScene,
  type ValidationOptions,
  type ValidationResult,
  withExternalDims,
} from '@keyif/scene-engine';
import { externalProductView } from '../projects/external-product.view';
import type { DesignExternalProductsResponse } from './dto/room.response';
import { placeable, toTemplateRef } from '../config-lines/template-visibility';
import { EntitlementsService, type PlacementHeadroom, placementRefusal } from '../entitlements/entitlements.service';
import { HomesService } from '../homes/homes.service';
import { DesignBakesService } from './design-bakes.service';
import { type Design, InteractionType, Prisma, UserFeature } from '../generated/prisma/client';
import { PrismaService } from '../prisma/prisma.service';
import { ModularCatalogProvider } from './modular-catalog.provider';
import { PUBLIC_MAPPING_SELECT, publicMappingOf } from '../modular-systems/modular-systems.service';
import { PUBLIC_PRODUCT_INPUT } from '../catalog/public-where';
import { placeEventItems } from './place-events';
import { CATALOGUE_PRODUCT_INCLUDE, pricedProductOf } from './priced-product';

/** CV2-09a1 per-product recess metadata, server-derived from catalogue data only; never client authority. */
export interface ProductRecessFields extends RecessResolution {
  acceptsRecessed: boolean;
  recessShape: string | null;
  recessAssetId: string | null;
  recessAssetVersion: number | null;
}

/**
 * Items one save or check may carry (CV3-01a-2): the paid plan's 200 placements, 60 run modules and 60 slotted
 * appliances fit with room to spare.
 */
export const MAX_SCENE_ITEMS = 400;

/** CV3-01b §6.3: the `CONFIG_*` refusals of new or changed items, in the order one is chosen when several apply. */
const CONFIG_REFUSALS = ['CONFIG_REQUIRED', 'CONFIG_TEMPLATE_UNKNOWN', 'CONFIG_LINE_UNAVAILABLE', 'CONFIG_REVISION_STALE', 'CONFIG_INVALID'] as const;

/** A composition record or an item naming one (what the modular catalogue is needed for). */
const hasModularContent = (scene: SceneDocument): boolean =>
  (scene.compositions?.length ?? 0) > 0 || scene.items.some((item) => item.compositionId !== undefined);

/**
 * MOD-1a §5: the `COMPOSITION_*` refusals of a save or check (every BLOCK the composition rules give), in the order one
 * is chosen when several apply: catalogue-free shape first, then the catalogue, then the layout.
 */
export const COMPOSITION_REFUSALS = [
  'COMPOSITION_DUPLICATE_ID',
  'COMPOSITION_UNKNOWN',
  'COMPOSITION_MEMBER_MISMATCH',
  'COMPOSITION_MEMBER_INVALID',
  'COMPOSITION_INVALID',
  'COMPOSITION_SYSTEM_UNKNOWN',
  'COMPOSITION_SYSTEM_UNAVAILABLE',
  'COMPOSITION_REVISION_STALE',
  'COMPOSITION_MEMBER_MISSING',
  'COMPOSITION_FINISH_MISMATCH',
  'COMPOSITION_LAYOUT_MISMATCH',
  'COMPOSITION_SELF_OVERLAP',
  'COMPOSITION_OPEN_END',
] as const;

/**
 * MOD-1a §5: one explicit feature check per scene capability (`assertFeatures`), by the name of the `DesignsService`
 * method that runs it. A `Record` over `SceneCapability`, so a new capability without a check does not compile (and a
 * test asserts the keys).
 */
export const SCENE_FEATURE_CHECKS = {
  'custom-furniture-v1': 'assertCustomFurniture',
  // CV3-04: `custom-furniture-v2` (worktops) is CV3 content too; the CV3 check covers it (run once, see below).
  'custom-furniture-v2': 'assertCustomFurniture',
  // CV3-09 (review R3): storage content (a storage template item, or `config.interior`) needs CUSTOM_STORAGE_ENABLED; not registry-driven.
  'custom-furniture-v3': 'assertCustomStorage',
  'modular-v1': 'assertModular',
  // MOD-7 7b: free members (`pose`) are modular content too; the same check covers them (run once, see `assertFeatures`).
  'modular-v2': 'assertModular',
  // CV2-04g: `recess-ceiling-v1` needs the catalogue to know which items are recessed ceiling guests, so its client check runs
  // after `catalogFor` (`assertRecessCeilingCapability`); the flag rule needs no write-time check (with RECESS_ENABLED off
  // no item resolves a depth, so no content can be new or changed).
  'recess-ceiling-v1': 'assertRecessCeiling',
  // CV2-16e0a: `params` and `host` share the one flag and the one check (run once, see `assertFeatures`).
  'item-params-v1': 'assertItemParams',
  'item-host-v1': 'assertItemParams',
  // CV2-21: layered curtain rails (new or changed layers need the flag; removal-only edits never do).
  'curtain-layers-v1': 'assertCurtainLayers',
  // CV2-25a1: skirting presets (new or changed skirting-v1 baseboard content needs the flag; removal-only edits never do).
  'skirting-v1': 'assertSkirting',
  // M9-4 P1c: items the scan-to-editor matcher placed (origin MATCH): new or changed ones need ROOM_MATCH_ENABLED; removal-only edits never do.
  'match-origin-v1': 'assertMatchOrigin',
  // LV-8 ADR-1: free colour (a new or changed `colorHex` needs the flag; removal-only edits never do).
  'material-color-v1': 'assertMaterialColor',
  // LV-8 ADR-1 stage 1b: the design layer, one check per family (new or changed zones need the flag; removal-only edits never do).
  'design-zones-v1': 'assertDesignZones',
  'design-walls-v1': 'assertDesignWalls',
  'design-openings-v1': 'assertDesignOpenings',
  // LV-8f-4: designed frame-only wall openings (their own flag, independent of the walls and skylight flags).
  'design-wall-openings-v1': 'assertDesignWallOpenings',
  // CV3-09s: catalogue guests on the lower shelves of storage modules (a new or changed `shelf` needs CUSTOM_STORAGE_ENABLED).
  'storage-shelf-v1': 'assertShelfHosting',
  // CV3-10: wall treatments (a new or changed panel / recesses or LED switch needs WALL_TREATMENTS_ENABLED; removal-only edits never do).
  'wall-treatments-v1': 'assertWallTreatments',
  // S1-01: saved camera poses (a new id or a changed entry needs SAVED_CAMERAS_ENABLED; deletion and reordering never do).
  'saved-cameras-v1': 'assertSavedCameras',
  // v1-7a: a camera's vertical shift is part of its entry, so the same check covers it.
  'saved-cameras-v2': 'assertSavedCameras',
  // S7-02: light profile selection (a new or changed profileId needs LIGHT_PROFILES_ENABLED; removal never does).
  'light-profiles-v1': 'assertLightProfiles',
  // CV3-11: built-in light lines, stair lights and recess lighting extras (a new or changed one needs LIGHT_LINES_ENABLED; removal-only edits never do).
  'light-lines-v1': 'assertLightLines',
  // 66-E E1: a new or changed `fold` needs the flag; `bedding-drape-v1` needs the catalogue (see `assertBeddingDrapeCapability`) and has no flag check
  // (with the flag off no product resolves a drape, so no scene content is a draped guest).
  'bedding-fold-v1': 'assertBeddingFold',
  'bedding-drape-v1': 'assertBeddingDrape',
  // PRO-V1-8: off-platform products (a new or swapped-in item needs EXTERNAL_PRODUCTS_ENABLED; moving, keeping or removing a stored one never does).
  'external-products-v1': 'assertExternalProducts',
  // PRO-V2-12: electrical points and their links (new or changed ones need ELECTRICAL_PLAN_ENABLED; taking any of them away never does).
  'electrical-points-v1': 'assertElectrical',
} as const satisfies Record<SceneCapability, string>;

/** PRO-V1-8: one of the owner's `external_products` rows, by its `external:` id. */
export interface ExternalCatalogueRow extends ExternalProductFacts, PricedExternalProduct {
  name: string;
  projectId: string;
}
/**
 * PRO-V1-8: whose off-platform products a loader may read: the signed-in owner's, or nobody's. The owner is always the authenticated user,
 * never derived from a scene. Without an owner (the default) the items have only the size they were saved with: no name, no price.
 */
export type ExternalOwner = { ownerId: string } | 'none';

export interface CatalogSnapshot {
  dims: Map<string, ProductDims>;
  priced: Map<string, PricedProduct>;
  recess: Map<string, ProductRecessFields>;
  /** Lighting dimensions per placed OBJECT product (`fixtureType` NONE for non-fixtures). */
  fixtures: Map<string, FixtureDims>;
}

/**
 * The scene's catalogue snapshot (`catalogFor`): engine dims, prices, recess fields, the template catalogue, the modular
 * catalogue (MOD-1a) and the ids of the loaded products the public catalogue shows (`placeable`, within `productFilter`).
 */
export interface SceneCatalogue {
  dims: Map<string, ProductDims>;
  priced: Map<string, PricedProduct>;
  recess: Map<string, ProductRecessFields>;
  /** Lighting dimensions per placed OBJECT product (`fixtureType` NONE for non-fixtures). */
  fixtures: Map<string, FixtureDims>;
  templates: TemplateCatalog;
  modular: ModularCatalog;
  visible: ReadonlySet<string>;
  /** GENEL-25: the loaded products that anybody may place (`offered`; `visible` still counts test listings, for their price). */
  offered: ReadonlySet<string>;
  /** PRO-V1-8: the owner's off-platform products of the scene; absent when loaded without an owner. Never in `priced`. */
  external?: ReadonlyMap<string, ExternalCatalogueRow>;
}

/** GENEL-25: whose earlier placements in which design a save or check may take back. */
interface PlacedBy {
  userId: string;
  designId: string;
}

/**
 * P3-7 S6: what `prepareSave` computed and `commitPrepared` writes: the validated, normalised scene with the checks' by-products (catalogue,
 * validation, cost, the placements to log) and the room's `updated_at` it was validated against.
 */
export interface PreparedSave {
  design: Design;
  scene: SceneDocument;
  submitted: SceneDocument;
  storedScene: SceneDocument;
  catalogue: SceneCatalogue;
  openingEnv: (CeilingOpeningEnv & { exposure: CeilingExposure }) | undefined;
  validation: ValidationResult;
  cost: CostSummary;
  dims: Map<string, ProductDims>;
  newlyPlaced: ReturnType<typeof placeEventItems<{ id: string; productId: string }>>;
  roomUpdatedAt: Date;
  /** S6 §4.5: `countedPlacements` of `scene` (what `designs.placement_count` gets unless the write re-normalises). */
  placementCount: number;
  /** S6 §4.5: the stored design's counted placements (the grandfather baseline) and the headroom read when the save grew (else null). */
  placedBefore: number;
  placementHeadroom: PlacementHeadroom | null;
}

const externalUuidsOf = (productIds: Iterable<string>): string[] => [...new Set([...productIds].flatMap((id) => externalProductUuid(id) ?? []))];

/** Issues echoed in a `PLACEMENT_BLOCKED` body before it is truncated (as `SCENE_INVALID` truncates its list). */
export const PLACEMENT_BLOCKED_MAX_ISSUES = 10;

/** The id the placements total leaves out for a design write: null for a home-design member that has no row yet (`new:<roomId>`). */
export const placementDesignId = (id: string): string | null => (id.startsWith('new:') ? null : id);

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
  /** P3-0: the home of the room's space; null only for designs of legacy rooms without an owner. */
  homeId: string | null;
  /** P3-7: the home design set this design is a member of; null for a standalone design. */
  homeDesignId: string | null;
  name: string;
  version: number;
  itemCount: number;
  thumbnailUrl: string | null;
  scene: SceneDocument;
  createdAt: string;
  updatedAt: string;
}

/** Prod-A9: list response omits `scene` (loaded on demand via `GET /designs/:id`). */
export type DesignListItemView = Omit<DesignView, 'scene'>;

export interface DesignSaveResult extends DesignView {
  validation: ValidationResult;
  cost: CostSummary;
}

/** MOD-3b §3.1: `GET /designs/:id/modular-catalogue`. */
export interface DesignModularCatalogue {
  systems: {
    id: string;
    status: string;
    /** MOD-9a: the system kind (SOFA, STORAGE). */
    kind: string;
    currentRev: number;
    revisions: Record<string, unknown>;
    mapping: ReturnType<typeof publicMappingOf>[];
  }[];
  visibleProductIds: string[];
}

/** The design read also tells the editor which gated features this environment offers (CV3-01a Part E). */
export interface DesignDetail extends DesignSaveResult {
  features: { customFurniture: boolean; customStorage: boolean; modular: boolean; itemParams: boolean; curtainLayers: boolean; skirting: boolean; materialColor: boolean; designZones: boolean; designWalls: boolean; designOpenings: boolean; designWallOpenings: boolean; wallThickness: boolean; wallTreatments: boolean; savedCameras: boolean; lightProfiles: boolean, lightLines: boolean };
  /**
   * LV-8g spec §4.1: whether the room's ceiling is open to the sky, recomputed on EVERY read (a level added later changes it). Only a hint so the
   * editor can grey the skylight tool out early; the server stays the authority. Present only while `DESIGN_OPENINGS_ENABLED` is on or the
   * design holds a skylight (a read without either is byte-identical to before).
   */
  ceilingExposure?: CeilingExposure;
}

/** LV-8g: the layer holds at least one skylight (the only designs that need the API's top-storey and stairwell facts). */
const hasSkylight = (scene: Pick<SceneDocument, 'designZones'>): boolean => (scene.designZones ?? []).some((z) => z.kind === 'CEILING_OPENING');

/**
 * FR-DSN-11/12/15/16/26 server side: designs are versioned scene documents; every save
 * re-runs the deterministic validation with catalog dimensions (never client-supplied)
 * and returns the authoritative cost summary.
 */
@Injectable()
export class DesignsService {
  private readonly logger = new Logger(DesignsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly entitlements: EntitlementsService,
    private readonly config: AppConfigService,
    private readonly modularCatalogs: ModularCatalogProvider,
    private readonly homes: HomesService,
    @Optional() private readonly bakes?: DesignBakesService,
  ) {}

  async listMine(userId: string, roomId?: string): Promise<DesignListItemView[]> {
    const rows = await this.prisma.design.findMany({
      where: { userId, deletedAt: null, ...(roomId ? { roomId } : {}) },
      orderBy: { updatedAt: 'desc' },
      select: {
        id: true,
        roomId: true,
        homeId: true,
        homeDesignId: true,
        name: true,
        version: true,
        itemCount: true,
        thumbnailUrl: true,
        createdAt: true,
        updatedAt: true,
      },
    });
    return rows.map((d) => ({
      id: d.id,
      roomId: d.roomId,
      homeId: d.homeId,
      homeDesignId: d.homeDesignId,
      name: d.name,
      version: d.version,
      itemCount: d.itemCount,
      thumbnailUrl: d.thumbnailUrl,
      createdAt: d.createdAt.toISOString(),
      updatedAt: d.updatedAt.toISOString(),
    }));
  }

  async get(userId: string, id: string): Promise<DesignDetail> {
    const design = await this.owned(userId, id);
    const scene = SceneDocumentSchema.parse(design.scene);
    // The stored scene is its own baseline: a rule narrowed since the save only warns (CV2-07a C1).
    // LV-8g: a design with a skylight is evaluated under the room's CURRENT exposure, so a level added since only warns (stored baseline = itself).
    const openingEnv = hasSkylight(scene) ? await this.ceilingOpeningEnv(design.roomId) : undefined;
    const catalogue = await this.catalogFor(scene, undefined, { templates: true, stored: scene, external: { ownerId: userId } });
    const { validation, cost } = await this.evaluate(design.roomId, scene, scene, undefined, catalogue, undefined, openingEnv);
    const features = this.features();
    const ceilingExposure = openingEnv?.exposure ?? (features.designOpenings ? (await loadCeilingExposure(this.prisma, design.roomId)).exposure : undefined);
    return {
      ...this.view(design),
      validation,
      cost: await this.withInquiryFlags(cost),
      features,
      ...(ceilingExposure ? { ceilingExposure } : {}),
    };
  }

  /** LV-8g: the facts only the API knows about a skylight's room: top storey (HomeSpace/HomeLevel) and the stairwell cuts of its home. */
  private async ceilingOpeningEnv(roomId: string, strict = false): Promise<CeilingOpeningEnv & { exposure: CeilingExposure }> {
    const { exposure, space } = await loadCeilingExposure(this.prisma, roomId);
    return { exposure, stairRings: space ? await loadStairCeilingRings(this.homes, space, strict) : [] };
  }

  private features(): DesignDetail['features'] {
    return {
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
      designWallOpenings: this.config.get('DESIGN_WALL_OPENINGS_ENABLED'),
      wallThickness: this.config.get('WALL_THICKNESS_ENABLED'),
      wallTreatments: this.config.get('WALL_TREATMENTS_ENABLED'),
      savedCameras: this.config.get('SAVED_CAMERAS_ENABLED'),
      lightProfiles: this.config.get('LIGHT_PROFILES_ENABLED'),
      lightLines: this.config.get('LIGHT_LINES_ENABLED'),
      // PRO-V1-8: sent only when on, so the answer is unchanged while the flag is off.
      ...(this.config.get('EXTERNAL_PRODUCTS_ENABLED') ? { externalProducts: true } : {}),
      // PRO-V1-7b: the same.
      ...(this.config.get('PROJECT_RENDERS_ENABLED') ? { projectRenders: true } : {}),
      // PRO-V2-12: the same.
      ...(this.config.get('ELECTRICAL_PLAN_ENABLED') ? { electricalPlan: true } : {}),
    };
  }

  /**
   * CV2-05g F15: tells the design-inquiry screens which vendors of the design take new inquiries, so a vendor with
   * `inquiry=false` can be skipped up front (the server still refuses it with INQUIRY_DISABLED). Only the read
   * endpoint carries it; a save does not pay for the extra query. Absent or non-boolean prefs mean "on".
   */
  async withInquiryFlags(cost: CostSummary): Promise<CostSummary> {
    if (!cost.vendors.length) return cost;
    const rows = await this.prisma.vendorProfile.findMany({
      where: { id: { in: cost.vendors.map((v) => v.vendorId) } },
      select: { id: true, slug: true, contactPrefs: true },
    });
    // S5: a display-only vendor (Açık Katalog) never takes one, whatever its editable prefs say, nor does a vendor whose lines in
    // this design hold a display product (the licence follows the asset); messaging refuses both too.
    const shown = await displayOnlyIds(this.prisma, [...cost.lines, ...(cost.surfaceLines ?? [])].map((l) => l.productId));
    const holdsShown = new Set([...cost.lines, ...(cost.surfaceLines ?? [])].filter((l) => shown.has(l.productId)).map((l) => l.vendorId));
    const accepts = new Map(
      rows.map((r) => [r.id, !isDisplayOnlyVendorSlug(r.slug) && !holdsShown.has(r.id) && publicContactPrefs(r.contactPrefs).inquiry]),
    );
    return { ...cost, vendors: cost.vendors.map((v) => Object.assign({}, v, { acceptsInquiries: accepts.get(v.vendorId) ?? true })) };
  }

  async create(userId: string, roomId: string, name: string): Promise<DesignView> {
    const room = await this.prisma.room.findFirst({
      where: { id: roomId, userId, deletedAt: null },
    });
    if (!room) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
    // P3-2m review L2: an ARKit outline has no walls or ceiling to design.
    if (room.source === 'ARKIT') throw new BadRequestException({ code: 'ROOM_NOT_DESIGNABLE', message: 'This area is an outline and cannot be designed.' });
    const scene = emptyScene(roomId);
    // P3-0 §5.2: homeId comes from the room's space (swept into existence when missing), read FOR SHARE so a
    // concurrent move of the room is waited for.
    const design = await this.prisma.$transaction(async (tx) => {
      const home = await this.homes.ensureHome(tx, userId, roomId);
      // Review 2 A3: the room was live when read above, but a merge or delete may have committed while this transaction waited for the
      // space lock; `ensureHome` read it again under that lock. Same answer as for a room that was already gone.
      if (!home) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Room not found.' });
      // The quota check and the insert share this transaction and the user lock, so racing creates cannot pass the last unit together.
      await this.entitlements.assertDesignCreate(userId, tx);
      return tx.design.create({
        data: {
          userId,
          roomId,
          homeId: home.homeId,
          name,
          scene: scene as unknown as Prisma.InputJsonValue,
          itemCount: 0,
          placementCount: 0,
        },
      });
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
    capabilities: ReadonlySet<string> = new Set(),
  ): Promise<DesignDetail> {
    const design = await this.owned(userId, id);
    const prepared = await this.prepareSave(userId, design, input, capabilities);
    const updated = await this.prisma.$transaction((tx) => this.commitPrepared(tx, userId, prepared, input));
    return { ...this.view(updated), validation: prepared.validation, cost: prepared.cost, features: this.features() };
  }

  /**
   * P3-7 S6 (spec §6.5): everything `save` does before its transaction, extracted unchanged so a design can be validated by a caller that
   * writes it inside its own transaction (`HomeDesignsService.apply`): the version check against the loaded `design`, the scene parse, the room
   * snap, the capability and feature gates, the catalogue rules, the product rules, the placement quota and the validation (a BLOCK is the
   * 400 PLACEMENT_BLOCKED). It writes nothing. `design` is the row as loaded by the caller; the room is read here.
   */
  async prepareSave(
    userId: string,
    design: Design,
    input: { scene: unknown; baseVersion: number },
    capabilities: ReadonlySet<string> = new Set(),
    shared: {
      /** A catalogue the caller loaded once for several scenes (`catalogForScenes`); it must cover this scene and the stored one. */
      catalogue?: SceneCatalogue;
      /**
       * The stored scene the FEATURE-FLAG checks compare against instead of the stored one: the stored scene with the restored field put
       * back, so an undo of stored content is "no change" to a flag that is off now (a restore of a colour after the flag was turned off).
       */
      featureBaseline?: SceneDocument;
    } = {},
  ): Promise<PreparedSave> {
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
    // LV-8e: the layer is snapped to 1 cm before any rule and before the stored-vs-incoming comparison (both sides; `snapDesignZones`).
    const roomRow = await this.prisma.room.findUniqueOrThrow({ where: { id: design.roomId } });
    const snapRoom = RoomDocumentSchema.parse(roomRow.document); // raw-room: the outline and wall ids, for the 1 cm snap
    const snapPolygon = snapRoom.floorPolygon;
    let submitted = withoutEmptyElectrical(withSnappedLayer(parsed.data, snapPolygon, snapRoom.walls));
    if (submitted.roomId !== design.roomId)
      throw new BadRequestException({
        code: 'SCENE_ROOM_MISMATCH',
        message: 'Scene belongs to a different room.',
      });
    const storedScene = withSnappedLayer(SceneDocumentSchema.parse(design.scene), snapPolygon, snapRoom.walls);
    this.assertSceneCapabilities(storedScene, submitted, capabilities);
    await this.assertFeatures(shared.featureBaseline ?? storedScene, submitted);
    this.assertItemCount(submitted);
    this.assertElectricalLimits(storedScene, submitted);
    this.assertRunItems(storedScene, submitted);
    // CV3-01b §6.3: one catalogue load (products, templates, pinned revisions, line options, modular systems) serves the
    // CONFIG_* and COMPOSITION_* checks and the validation below.
    const catalogue = shared.catalogue ?? (await this.catalogFor(submitted, undefined, { templates: true, stored: storedScene, placedBy: { userId, designId: design.id }, external: { ownerId: userId } }));
    submitted = await this.withExternalProducts(design, storedScene, submitted, catalogue);
    this.assertRecessCeilingCapability(storedScene, submitted, catalogue, capabilities);
    this.assertBeddingDrapeCapability(storedScene, submitted, catalogue, capabilities);
    this.assertConfiguredItems(storedScene, submitted, catalogue);
    this.assertCompositions(storedScene, submitted, catalogue);

    const room = roomRow;
    // LV-8 ADR-1 §3.4: everything below evaluates the design, so it reads the room as designed (the same object without a layer).
    const roomDoc = effectiveRoom(RoomDocumentSchema.parse(room.document), submitted);
    const openingEnv = hasSkylight(submitted) ? await this.ceilingOpeningEnv(design.roomId, true) : undefined;
    this.assertDesignLayer(storedScene, submitted, roomDoc, openingEnv);
    // M9-4 P1c: matcher-origin items are earned (its scanned objects are needed; the room is already loaded).
    await this.assertMatchBacking(userId, design.roomId, storedScene, submitted, roomDoc);
    // CV3-03 §7: the server stores derived run poses (and the guests carried with them), never the client's cache.
    const scene = this.normalise(roomDoc, submitted, catalogue, storedScene);
    await this.assertProductRules(roomDoc, scene, storedScene);
    this.assertReferencesOffered(storedScene, scene, catalogue);
    // FR-SUB-10 placement quota. CV2-16c2: up to the room's default-spot cap, listed default spots do not count; CV3 §9: a
    // kitchen run is one placement, its modules and slotted appliances are free. S6 §4.5: per room and in total, grandfathered
    // (only growth above a limit is refused; `before` is counted from the stored scene, never read from the column).
    const placementCount = countedPlacements(scene, roomDoc);
    const placedBefore = countedPlacements(storedScene, effectiveRoom(snapRoom, storedScene));
    // A home-design member not created yet (`new:<roomId>`, HomeDesignsService.apply) has no row to leave out of the total.
    const placementHeadroom = await this.entitlements.assertPlacements(userId, placementDesignId(design.id), { before: placedBefore, after: placementCount });
    // C1: an item kept with its stored product and anchor stays saveable after a rule narrowed.
    const { validation, cost, dims } = await this.evaluate(design.roomId, scene, storedScene, undefined, catalogue, roomDoc, openingEnv);
    const roomUpdatedAt = room.updatedAt;
    if (!validation.ok) {
      throw new BadRequestException({
        code: 'PLACEMENT_BLOCKED',
        message: validation.issues.find((i) => i.severity === 'BLOCK')!.message,
        details: blockedDetails(validation),
      });
    }

    // FR-REC-06: log newly placed products (diff against the previous scene by (item id, product id), so a swap to a
    // family sibling under the same item id is a placement of the new product; CV2-05v-2c).
    // CV2-16c2: the automatically placed default spots are not a user's placement choice, so they log no PLACE event.
    const newlyPlaced = placeEventItems(storedScene.items, scene, roomDoc, dims);
    return { design, scene, submitted, storedScene, catalogue, openingEnv, validation, cost, dims, newlyPlaced, roomUpdatedAt, placementCount, placedBefore, placementHeadroom };
  }

  /**
   * The write half of `save` (extracted, behaviour unchanged): inside the caller's transaction, lock the room row, re-validate when the room
   * changed since `prepareSave`, then the compare-and-set on the version `input.baseVersion`. A lost race is 409 VERSION_CONFLICT.
   */
  async commitPrepared(
    tx: Prisma.TransactionClient,
    userId: string,
    prepared: PreparedSave,
    input: { baseVersion: number; name?: string; autosave?: boolean },
  ): Promise<Design> {
    const { design, scene, submitted, storedScene, catalogue, openingEnv, dims, newlyPlaced, roomUpdatedAt } = prepared;
    const id = design.id;

    // Task 61-H (review 1): a room edit committed after the check above (e.g. a lower ceiling) must not let this save
    // through unchecked. Lock the room row (a room PATCH holds it while it writes, so this waits for it and then sees
    // the new room); if it changed since the validation, validate again against the locked room. The room PATCH in
    // turn re-reads the designs' stamp after its own write, so the opposite order is a 409 there.
    const [locked] = await tx.$queryRaw<{ updated_at: Date; document: unknown }[]>`
      SELECT updated_at, document FROM rooms WHERE id = ${design.roomId} FOR SHARE`;
    let toWrite = scene;
    let placementCount = prepared.placementCount;
    if (locked && locked.updated_at.getTime() !== roomUpdatedAt.getTime()) {
      // Merge with CV3: the scene is normalised again under the locked room (its run poses, CV3-03 §7) and validated
      // with the same options as `evaluate` (templates and the run geometry baseline under the locked room); that
      // scene is the one written, so no run pose of the older room is stored.
      const lockedRoom = effectiveRoom(RoomDocumentSchema.parse(locked.document), submitted);
      toWrite = this.normalise(lockedRoom, submitted, catalogue, storedScene);
      placementCount = countedPlacements(toWrite, lockedRoom);
      // S6 §4.5 review: the count under the locked room may differ from the checked one (a moved default-spot cap): re-checked with
      // the same grandfather rule, against the headroom read in `prepareSave` (read now, in this transaction, if that save did not grow).
      if (placementCount > prepared.placementCount && placementCount > prepared.placedBefore) {
        const headroom = prepared.placementHeadroom ?? (await this.entitlements.placementHeadroom(userId, placementDesignId(design.id), tx));
        const refusal = placementRefusal(headroom, prepared.placedBefore, placementCount);
        if (refusal) throw refusal;
      }
      const recheck = validateScene(lockedRoom, toWrite, dims, this.validationOptions(lockedRoom, storedScene, dims, catalogue.templates, {
        catalog: catalogue.modular,
        visible: catalogue.visible,
      }, openingEnv));
      if (!recheck.ok)
        throw new BadRequestException({
          code: 'PLACEMENT_BLOCKED',
          message: recheck.issues.find((i) => i.severity === 'BLOCK')!.message,
          details: blockedDetails(recheck),
        });
    }
    // Compare-and-set on the version (S-F3): two saves from one base version cannot both land, so a stale tab can
    // never overwrite content the capability guard just let through.
    const written = await tx.design.updateMany({
      where: { id, version: input.baseVersion, deletedAt: null },
      data: {
        scene: toWrite as unknown as Prisma.InputJsonValue,
        version: { increment: 1 },
        itemCount: toWrite.items.length,
        placementCount,
        ...(input.name ? { name: input.name } : {}),
      },
    });
    if (written.count !== 1) {
      const current = await tx.design.findUnique({ where: { id }, select: { version: true } });
      throw new ConflictException({
        code: 'VERSION_CONFLICT',
        message: 'This design was changed elsewhere. Reload to continue.',
        details: { currentVersion: current?.version ?? null },
      });
    }
    const row = await tx.design.findUniqueOrThrow({ where: { id } });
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
  }

  /**
   * The save rules for the surface and door/window products a scene refers to (extracted from `save`, behaviour unchanged;
   * AI-04 repeats them on a proposal before it is returned). Only refs that changed against `storedScene` are checked, so a
   * design whose product was later delisted still saves (it shows as unpriced instead).
   */
  async assertProductRules(roomDoc: RoomDocument, scene: SceneDocument, storedScene: SceneDocument): Promise<void> {
    // LV-8e: zone refs come from `surfaceReferences`, i.e. only from zones that survive `effectiveRoom`. A new or changed zone that the
    // layer drops is a BLOCK refused earlier by `assertDesignLayer` (and a stored one only warns), so no zone product skips these rules.
    const previous = surfaceReferences(storedScene, roomDoc);
    const refs = surfaceReferences(scene, roomDoc).filter((ref) => {
      const old = previous.find(
        (r) => r.target === ref.target && r.wallIndex === ref.wallIndex && r.structureId === ref.structureId && r.zoneId === ref.zoneId,
      );
      return JSON.stringify(old?.material) !== JSON.stringify(ref.material);
    });
    const surfaceRows = await this.prisma.product.findMany({
      where: { id: { in: refs.flatMap((r) => r.material.productId ? [r.material.productId] : []) } },
      include: { surface: true, vendor: { select: { status: true } } },
    });
    for (const ref of refs) {
      if (!ref.material.productId) continue;
      const p = surfaceRows.find((p) => p.id === ref.material.productId);
      if (
        !p ||
        p.status !== 'ACTIVE' ||
        p.deletedAt ||
        p.takenDownAt ||
        p.vendor.status !== 'APPROVED' ||
        p.kind !== 'SURFACE' ||
        !p.surface?.targets.includes(ref.target)
      )
        throw new UnprocessableEntityException({
          code: 'SURFACE_PRODUCT_INVALID',
          field: ref.target,
          // LV-8e: a floor or ceiling zone finish product passes the same rules as the base finish (active, approved vendor, SURFACE, target).
          ...(ref.zoneId !== undefined ? { details: { zoneId: ref.zoneId } } : {}),
          message: 'Choose an active surface product for this target.',
        });
    }
    // Task 50-A: a door/window product fitted into an opening must be an active product of the
    // opening's own type. Like surfaces, only refs that changed are checked, so a design whose
    // door product was later delisted still saves (it shows as unpriced instead).
    const previousOpenings = openingProductRefs(storedScene, roomDoc);
    const openingRefs = openingProductRefs(scene, roomDoc).filter((ref) => {
      const old = previousOpenings.find((r) => r.openingId === ref.openingId);
      return old?.productId !== ref.productId || old?.variantId !== ref.variantId;
    });
    await this.assertOpeningProducts(openingRefs, roomDoc);
  }

  /**
   * Task 50-A: a door/window product fitted into an opening must be an active product of the opening's own type (and a variant
   * of it). Shared by the save rules and the atomic pick (CV2-16d0c); callers pass only the refs that are new or changed.
   * GENEL-25: the pick writes without `prepareSave`, so the whole `offered` rule is here.
   */
  async assertOpeningProducts(
    refs: { openingId: string; productId: string; variantId?: string }[],
    roomDoc: RoomDocument,
  ): Promise<void> {
    if (refs.length === 0) return;
    const types = new Map(roomOpenings(roomDoc).map((o) => [o.id, o.type]));
    const openingRows = await this.prisma.product.findMany({
      where: { id: { in: refs.map((r) => r.productId) } },
      include: { opening: true, variants: { select: { id: true } }, vendor: { select: { status: true, slug: true, isTest: true } } },
    });
    for (const ref of refs) {
      const p = openingRows.find((row) => row.id === ref.productId);
      if (
        !p ||
        !offered(p) ||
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

  /**
   * GENEL-25: a new finish, door or window may name only a product that anybody may use. `assertProductRules` judges the walls, zones and
   * openings the room has; a reference to one it does not have is ignored but stored, and would then count as "this design holds the product".
   * An id that does not exist is refused alike, so the answer does not tell a hidden product from none.
   */
  private assertReferencesOffered(stored: SceneDocument, scene: SceneDocument, catalogue: SceneCatalogue): void {
    const held = new Set(sceneProductIds(stored));
    const refused = (id: string) => !catalogue.offered.has(id) && !held.has(id);
    if (surfaceProductIds(scene).some(refused))
      throw new UnprocessableEntityException({ code: 'SURFACE_PRODUCT_INVALID', message: 'Choose an active surface product for this target.' });
    if (openingProductIds(scene).some(refused))
      throw new UnprocessableEntityException({ code: 'OPENING_PRODUCT_INVALID', message: 'Choose an active door or window product of the same type for this opening.' });
  }

  /** Dry run for the editor when it wants the server's opinion without persisting (e.g. before an inquiry). */
  async check(
    userId: string,
    id: string,
    scene: unknown,
    capabilities: ReadonlySet<string> = new Set(),
  ): Promise<{ validation: ValidationResult; cost: CostSummary }> {
    const design = await this.owned(userId, id);
    this.assertRawItemCount(scene);
    const result = SceneDocumentSchema.safeParse(scene);
    if (!result.success) {
      throw new BadRequestException({
        code: 'SCENE_INVALID',
        message: 'The scene document is not valid.',
        details: result.error.issues.slice(0, 10),
      });
    }
    const roomRow = await this.prisma.room.findUniqueOrThrow({ where: { id: design.roomId } });
    const snapRoom = RoomDocumentSchema.parse(roomRow.document); // raw-room: the outline and wall ids, for the 1 cm snap
    const snapPolygon = snapRoom.floorPolygon;
    let parsed = withSnappedLayer(result.data, snapPolygon, snapRoom.walls);
    const stored = withSnappedLayer(SceneDocumentSchema.parse(design.scene), snapPolygon, snapRoom.walls);
    this.assertSceneCapabilities(stored, parsed, capabilities);
    await this.assertFeatures(stored, parsed);
    this.assertItemCount(parsed);
    this.assertElectricalLimits(stored, parsed);
    this.assertRunItems(stored, parsed);
    const catalogue = await this.catalogFor(parsed, undefined, { templates: true, stored, placedBy: { userId, designId: design.id }, external: { ownerId: userId } });
    parsed = await this.withExternalProducts(design, stored, parsed, catalogue);
    this.assertRecessCeilingCapability(stored, parsed, catalogue, capabilities);
    this.assertBeddingDrapeCapability(stored, parsed, catalogue, capabilities);
    this.assertConfiguredItems(stored, parsed, catalogue);
    // MOD-1a review: check never throws on composition BLOCKs; it returns them in the validation, so the configurator can
    // list every issue. Save refuses them (`assertCompositions`).
    const room = roomRow;
    const roomDoc = effectiveRoom(RoomDocumentSchema.parse(room.document), parsed);
    await this.assertMatchBacking(userId, design.roomId, stored, parsed, roomDoc);
    // CV3-03 §7: the same normalisation (and its re-parse) as a save, so check answers what a save would store.
    const normalised = this.normalise(roomDoc, parsed, catalogue, stored);
    const openingEnv = hasSkylight(parsed) ? await this.ceilingOpeningEnv(design.roomId) : undefined;
    const { validation, cost } = await this.evaluate(design.roomId, normalised, stored, undefined, catalogue, roomDoc, openingEnv);
    return { validation, cost };
  }

  /**
   * MOD-3b §3.1: the editor's design-scoped modular catalogue. Exactly what the provider loads for this design's **stored**
   * scene (pinned non-ACTIVE systems only up to `publishedRev`, plus ACTIVE ones), plus the public by-product mapping
   * fields of the loaded systems. Owner-only; 404 with the flag off.
   */
  async modularCatalogue(userId: string, id: string): Promise<DesignModularCatalogue> {
    if (!this.config.get('MODULAR_ENABLED')) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Design not found.' });
    const design = await this.owned(userId, id);
    const parsed = SceneDocumentSchema.safeParse(design.scene);
    if (!parsed.success) return { systems: [], visibleProductIds: [] };
    const stored = parsed.data;
    const { modular, visible } = await this.catalogFor(stored, undefined, { stored });
    const ids = [...modular.keys()];
    const rows = ids.length
      ? await this.prisma.modularSystemProduct.findMany({
          where: { systemId: { in: ids }, product: PUBLIC_PRODUCT_INPUT },
          orderBy: [{ moduleKey: 'asc' }, { finishKey: 'asc' }],
          select: { systemId: true, ...PUBLIC_MAPPING_SELECT },
        })
      : [];
    const members = new Set((stored.compositions ?? []).flatMap((c) => c.modules.map((m) => m.itemId)));
    // Member products the reader may see, plus the mapped products of the returned systems (public rows only).
    const memberProducts = new Set(stored.items.filter((i) => members.has(i.id)).map((i) => i.productId));
    const mapped = rows.filter((row) => modular.get(row.systemId)?.mapping.has(`${row.moduleKey}|${row.finishKey}`)).map((row) => row.product.id);
    const shown = new Set([...[...visible].filter((pid) => memberProducts.has(pid)), ...mapped]);
    return {
      systems: ids.map((systemId) => {
        const entry = modular.get(systemId)!;
        return {
          id: systemId,
          status: entry.status,
          kind: entry.kind,
          currentRev: entry.currentRev,
          revisions: Object.fromEntries([...entry.revisions].sort(([a], [b]) => a - b).map(([rev, payload]) => [String(rev), payload])),
          // Only the rows the provider's mapping holds, so the two reads of one request cannot disagree.
          mapping: rows
            .filter((row) => row.systemId === systemId && entry.mapping.has(`${row.moduleKey}|${row.finishKey}`))
            .map(publicMappingOf),
        };
      }),
      // Only what the editor needs: the products of the composition members plus the mapped products it was sent.
      visibleProductIds: [...shown],
    };
  }

  /**
   * PRO-V1-8: the off-platform products the editor of this design needs: those of the project its home is in (what may be placed; none while the
   * flag is off) and those its stored scene already holds, also of a project the home has left. Owner only.
   */
  async externalProducts(userId: string, id: string): Promise<DesignExternalProductsResponse> {
    const design = await this.owned(userId, id);
    const parsed = SceneDocumentSchema.safeParse(design.scene);
    const placedIds = parsed.success ? externalUuidsOf(parsed.data.items.map((i) => i.productId)) : [];
    const link = this.config.get('EXTERNAL_PRODUCTS_ENABLED') ? await this.externalProject(design) : null;
    const [placeable, placed] = await Promise.all([
      link ? this.prisma.externalProduct.findMany({ where: { projectId: link.projectId, project: { userId } }, orderBy: [{ createdAt: 'desc' }, { id: 'desc' }] }) : [],
      placedIds.length ? this.prisma.externalProduct.findMany({ where: { id: { in: placedIds }, project: { userId } } }) : [],
    ]);
    return { project: link ? { id: link.project.id, name: link.project.name } : null, placeable: placeable.map(externalProductView), placed: placed.map(externalProductView) };
  }

  /** The project the design's home is in, of the design's owner. */
  private async externalProject(design: Pick<Design, 'homeId' | 'userId'>) {
    if (!design.homeId) return null;
    return this.prisma.projectHome.findFirst({
      where: { homeId: design.homeId, project: { userId: design.userId } },
      select: { projectId: true, project: { select: { id: true, name: true } } },
    });
  }

  /**
   * PRO-V1-8 (spec section 5): the reference rule, then the scene with every size block stamped from the row. A product that is not in the stored
   * scene must be the owner's, in the project the design's home is in; a foreign, unknown, deleted or unlinked one gets one and the same answer.
   * A product already stored stays savable (and may be copied) without its row, with the size it was stored with.
   */
  private async withExternalProducts(design: Design, stored: SceneDocument, scene: SceneDocument, catalogue: SceneCatalogue): Promise<SceneDocument> {
    if (!scene.items.some(isExternalItem)) return scene;
    const rows = catalogue.external ?? new Map<string, ExternalCatalogueRow>();
    const known = new Set(stored.items.map((i) => i.productId));
    const fresh = scene.items.filter((i) => isExternalItem(i) && !known.has(i.productId));
    if (fresh.length) {
      const link = await this.externalProject(design);
      const refused = fresh.filter((i) => !link || rows.get(i.productId)?.projectId !== link.projectId);
      if (refused.length)
        throw new UnprocessableEntityException({
          code: 'EXTERNAL_PRODUCT_INVALID',
          message: 'Choose an off-platform product of the project this home is in.',
          details: { itemIds: refused.map((i) => i.id) },
        });
    }
    return stampExternalItems(scene, stored, rows);
  }

  async rename(userId: string, id: string, name: string): Promise<DesignView> {
    await this.owned(userId, id);
    return this.view(await this.prisma.design.update({ where: { id }, data: { name } }));
  }

  async duplicate(userId: string, id: string): Promise<DesignView> {
    const design = await this.owned(userId, id);
    // S6 §4.5: a copy adds its placements to the total (and, as a new design, is held to the per-room limit); counted afresh, not
    // copied from the column, which may still hold the migration's backfill.
    const scene = SceneDocumentSchema.parse(design.scene);
    const placementCount = countedPlacements(scene, effectiveRoom(await this.roomDocument(design.roomId), scene));
    const copy = await this.prisma.$transaction(async (tx) => {
      const home = await this.homes.ensureHome(tx, userId, design.roomId);
      // Review 2 A3: the room (soft-deleted with its designs) went away while this transaction waited for the space lock.
      if (!home) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Design not found.' });
      await this.entitlements.assertDesignCreate(userId, tx);
      await this.entitlements.assertPlacements(userId, null, { before: 0, after: placementCount }, tx);
      return tx.design.create({
        data: {
          userId,
          roomId: design.roomId,
          homeId: home.homeId,
          name: `${design.name} (kopya)`,
          scene: design.scene as Prisma.InputJsonValue,
          itemCount: design.itemCount,
          placementCount,
        },
      });
    });
    return this.view(copy);
  }

  async remove(userId: string, id: string): Promise<void> {
    await this.owned(userId, id);
    await this.prisma.design.update({ where: { id }, data: { deletedAt: new Date() } });
    await this.bakes?.purgeForDesignIds([id]);
  }

  /**
   * CV3-03 §7 (ADR-03-1): the scene with every run member pose derived from its run and the room, and the members'
   * guests carried rigidly. `before` is the submitted scene itself (rev 2.1, review m7): the client's guest poses are
   * relative to its own cached host poses. `runOffset`, `inset` and widths are never changed (no clamping). The result is
   * parsed again (M5): a pose the schema refuses (non-finite) is a 400 `SCENE_INVALID`, never a stored poison document.
   */
  normalise(
    room: RoomDocument,
    scene: SceneDocument,
    catalogue: Pick<SceneCatalogue, 'dims' | 'templates'>,
    stored: SceneDocument = scene,
  ): SceneDocument {
    // 03d review m1/m4: the stored members are the memory: only their (server-derived) rotations decide a face swap, so a
    // new member's rotation is derived here, never trusted; members of a detached run keep their stored poses.
    const derived = applyRunPoses(room, scene, catalogue.dims, catalogue.templates, scene, runMemoryOf(stored));
    if (derived === scene) return scene;
    const reparsed = SceneDocumentSchema.safeParse(derived);
    if (!reparsed.success)
      throw new BadRequestException({
        code: 'SCENE_INVALID',
        message: 'The scene document is not valid.',
        details: reparsed.error.issues.slice(0, 10),
      });
    return reparsed.data;
  }

  /**
   * The public share's scene and cost (CV3-03 §7, 03b review m2 / security 3): one catalogue load and the room the caller
   * already holds. Run poses are derived with the whole scene **before** the published-products filter, so the share
   * shows what the owner sees; the cost is computed from the published products only, without a validation pass (the
   * share shows no issues). A normalisation failure never fails the share: it is logged (design id and error class, no
   * scene content) and the stored scene is shown.
   */
  async shareView(
    designId: string,
    scene: SceneDocument,
    roomDocument: unknown,
    published: ReadonlySet<string>,
  ): Promise<{ scene: SceneDocument; cost: CostSummary }> {
    const room = effectiveRoom(RoomDocumentSchema.parse(roomDocument), scene);
    const catalogue = await this.catalogFor(scene, undefined, { templates: true });
    let normalised = scene;
    if (scene.kitchenRuns?.length)
      try {
        normalised = this.normalise(room, scene, catalogue);
      } catch (error) {
        this.logger.warn(`share of design ${designId}: run normalisation failed (${(error as Error)?.constructor?.name ?? 'Error'}); showing the stored poses`);
      }
    const priced = new Map([...catalogue.priced].filter(([id]) => published.has(id)));
    const templates: TemplateCatalog = new Map([...catalogue.templates].filter(([id]) => published.has(id)));
    // CV3-04 §7: the share lists the run quantities (lengths, no prices). 04b review MJ-1 / mn-4: they come from the
    // poses the share shows (derived with the whole catalogue, as `normalise` did), with the parts of published modules
    // and the cutouts of published guests only, and never fail the share: on an error there are none (class-only log).
    const dims = new Map([...catalogue.dims].filter(([id]) => published.has(id)));
    let runLines: RunCostLine[] = [];
    if (normalised.kitchenRuns?.length)
      try {
        const { scene: derived, layout } = deriveRuns(room, normalised, catalogue.dims, catalogue.templates);
        runLines = runCostLinesOf(derived, layout, runParts(room, derived, layout, templates, dims), templates, dims);
      } catch (error) {
        this.logger.warn(`share of design ${designId}: run lines failed (${(error as Error)?.constructor?.name ?? 'Error'}); showing none`);
      }
    return { scene: normalised, cost: summarizeCost(normalised, priced, room, templates, dims, { runLines }) };
  }

  // ───────────────────────── internals ─────────────────────────

  /**
   * CV3-01a Part D: a client may write a scene only when it declared (`X-Scene-Capabilities`) every capability the
   * stored or the submitted scene needs; otherwise it would drop fields it does not know. 409, nothing written.
   */
  private assertSceneCapabilities(stored: SceneDocument, scene: SceneDocument, declared: ReadonlySet<string>): void {
    // ADR §5.5: a layer entry of a kind this build does not know cannot be declared by any client: 409 `design-zones-future`.
    const required = new Set<string>([
      ...requiredSceneCapabilities(stored),
      ...requiredSceneCapabilities(scene),
      ...undeclarableSceneCapabilities(stored),
      ...undeclarableSceneCapabilities(scene),
    ]);
    const missing = [...required].filter((key) => !declared.has(key)).sort();
    if (missing.length)
      throw new ConflictException({
        code: 'SCENE_CAPABILITY_REQUIRED',
        message: 'This design uses features this version of the app cannot save. Reload to continue.',
        details: { missing },
      });
  }

  /**
   * CV3-01a-2 (S-F2): a hard cap on the items a save or check may carry, before the quota and the pairwise validation,
   * so a body near the design limit cannot make the server validate hundreds of items. Not in the schema: a stored scene
   * always parses.
   */
  /** Issue B: fail fast before Zod-parsing or loading the room when the raw payload exceeds MAX_SCENE_ITEMS. */
  private assertRawItemCount(scene: unknown): void {
    if (scene && typeof scene === 'object' && Array.isArray((scene as { items?: unknown }).items)) {
      const count = (scene as { items: unknown[] }).items.length;
      if (count > MAX_SCENE_ITEMS)
        throw new UnprocessableEntityException({
          code: 'SCENE_ITEM_LIMIT',
          message: `A design can hold at most ${MAX_SCENE_ITEMS} items.`,
          details: { count, limit: MAX_SCENE_ITEMS },
        });
    }
  }

  private assertItemCount(scene: SceneDocument): void {
    if (scene.items.length > MAX_SCENE_ITEMS)
      throw new UnprocessableEntityException({
        code: 'SCENE_ITEM_LIMIT',
        message: `A design can hold at most ${MAX_SCENE_ITEMS} items.`,
        details: { count: scene.items.length, limit: MAX_SCENE_ITEMS },
      });
  }

  /**
   * CV3-03b security review 1: a run's member count is bounded before any engine work (normalisation, the baselines and
   * the pairwise run checks), so a body near the item cap cannot make the server compare hundreds of members of one run.
   * A run may keep what the stored scene already holds (the C1 count downgrade of `RUN_ITEM_LIMIT`), never more.
   */
  private assertRunItems(stored: SceneDocument, scene: SceneDocument): void {
    const counts = (s: SceneDocument) => {
      const byRun = new Map<string, number>();
      for (const item of s.items) if (item.runId !== undefined && item.slot === undefined) byRun.set(item.runId, (byRun.get(item.runId) ?? 0) + 1);
      return byRun;
    };
    const before = counts(stored);
    for (const [runId, count] of counts(scene))
      if (count > Math.max(RUN_ITEM_LIMIT, before.get(runId) ?? 0))
        throw new UnprocessableEntityException({
          code: 'RUN_ITEM_LIMIT',
          message: `A kitchen run can hold at most ${RUN_ITEM_LIMIT} modules.`,
          details: { runId, count, limit: RUN_ITEM_LIMIT },
        });
  }

  /** CV2-04g: nothing to refuse by flag: with `RECESS_ENABLED` off no product resolves a depth, so no scene content is a recessed guest. */
  private assertRecessCeiling(): void {}

  /**
   * CV2-04g §4.1: a client may write a scene with a recessed ceiling spot only when it declared `recess-ceiling-v1`; an older
   * tab would pin the spot flush and re-save a wrong `y`. 409, nothing written. Stored and submitted scenes both count.
   */
  private assertRecessCeilingCapability(
    stored: SceneDocument,
    scene: SceneDocument,
    { dims }: SceneCatalogue,
    declared: ReadonlySet<string>,
  ): void {
    const needs = (s: SceneDocument) => requiredSceneCapabilities(s, recessedCeilingItemIds(s, dims)).includes('recess-ceiling-v1');
    if ((needs(stored) || needs(scene)) && !declared.has('recess-ceiling-v1'))
      throw new ConflictException({
        code: 'SCENE_CAPABILITY_REQUIRED',
        message: 'This design uses features this version of the app cannot save. Reload to continue.',
        details: { missing: ['recess-ceiling-v1'] },
      });
  }

  /** 66-E E1: nothing to refuse by flag here: with `BEDDING_DRAPE_ENABLED` off no product resolves a drape, so no scene content is a draped guest. */
  private assertBeddingDrape(): void {}

  /**
   * 66-E E1: a client may write a scene holding a draped duvet or bedspread only when it declared `bedding-drape-v1`; an older tab would
   * float it. 409, nothing written. Stored and submitted scenes both count. (`bedding-fold-v1` is derived from the scene alone and
   * is covered by `assertSceneCapabilities`.)
   */
  private assertBeddingDrapeCapability(
    stored: SceneDocument,
    scene: SceneDocument,
    { dims }: SceneCatalogue,
    declared: ReadonlySet<string>,
  ): void {
    const needs = (s: SceneDocument) => requiredSceneCapabilities(s, new Set(), drapedBeddingItemIds(s, dims)).includes('bedding-drape-v1');
    if ((needs(stored) || needs(scene)) && !declared.has('bedding-drape-v1'))
      throw new ConflictException({
        code: 'SCENE_CAPABILITY_REQUIRED',
        message: 'This design uses features this version of the app cannot save. Reload to continue.',
        details: { missing: ['bedding-drape-v1'] },
      });
  }

  /**
   * 66-E E1: a new or changed `fold` on an item (compared with the stored item of the same id) needs `BEDDING_DRAPE_ENABLED`; an unchanged
   * stored value stays saveable with the flag off, and removing it is no change. A client that did not declare `bedding-fold-v1` is
   * refused earlier with 409 (`assertSceneCapabilities`), so `fold` is never stored or stripped silently.
   */
  private assertBeddingFold(stored: SceneDocument, scene: SceneDocument): void {
    if (this.config.get('BEDDING_DRAPE_ENABLED')) return;
    const before = new Map(stored.items.map((item) => [item.id, item.fold] as const));
    if (scene.items.some((item) => item.fold !== undefined && item.fold !== before.get(item.id)))
      throw new UnprocessableEntityException({
        code: 'FEATURE_DISABLED',
        message: 'Folded bedding is not available yet.',
        details: { feature: 'bedding-fold-v1', flag: 'BEDDING_DRAPE_ENABLED' },
      });
  }

  /**
   * MOD-1a §5: new or changed content of a gated feature needs that feature's flag (`SCENE_CAPABILITY_FLAGS`); unchanged
   * stored content stays saveable with the flag off. One explicit check per capability (`SCENE_FEATURE_CHECKS`), in
   * `SCENE_CAPABILITIES` order, each with its own change detection.
   */
  private async assertFeatures(stored: SceneDocument, scene: SceneDocument): Promise<void> {
    // Each check once, even when several capabilities share it (custom-furniture-v1/v2).
    for (const check of new Set(SCENE_CAPABILITIES.map((key) => SCENE_FEATURE_CHECKS[key]))) await this[check](stored, scene);
  }

  /** 422 `FEATURE_DISABLED {feature}`: changed content of a feature whose flag is off. */
  private featureDisabled(feature: SceneCapability, message: string): UnprocessableEntityException {
    return new UnprocessableEntityException({ code: 'FEATURE_DISABLED', message, details: { feature } });
  }

  /**
   * MOD-1a §5: a new or structurally changed composition (`changedCompositions`: transforms are ignored, so moving a
   * stored group is no change) needs `MODULAR_ENABLED`.
   */
  private assertModular(stored: SceneDocument, scene: SceneDocument): void {
    if (this.config.get('MODULAR_ENABLED')) return;
    if (changedCompositions(stored, scene).length) throw this.featureDisabled('modular-v1', 'Modular furniture is not available yet.');
  }

  /**
   * CV2-16e0a §2.5: a new or changed `params` or `host` on an item (compared with the stored item of the same id) needs
   * `ITEM_PARAMS_ENABLED`; unchanged stored values stay saveable with the flag off, and removing one is no change.
   * Details carry the flag name as well as the capability key.
   */
  private assertItemParams(stored: SceneDocument, scene: SceneDocument): void {
    if (this.config.get('ITEM_PARAMS_ENABLED')) return;
    const before = new Map(stored.items.map((item) => [item.id, item] as const));
    const changed = (field: 'params' | 'host') =>
      scene.items.some((item) => item[field] !== undefined && JSON.stringify(item[field]) !== JSON.stringify(before.get(item.id)?.[field]));
    const feature = changed('params') ? 'item-params-v1' : changed('host') ? 'item-host-v1' : null;
    if (!feature) return;
    throw new UnprocessableEntityException({
      code: 'FEATURE_DISABLED',
      message: 'Resizing and binding items is not available yet.',
      details: { feature, flag: 'ITEM_PARAMS_ENABLED' },
    });
  }

  /**
   * CV2-21 §3.1 (option a): a new or changed rail `layers` (compared by rail id with the stored scene) needs
   * `CURTAIN_LAYERS_ENABLED`. Flag changes: a new rail with layers, layers on a rail that had none, a grown `layers`, a slot that
   * newly names an item or a different one, a changed `open`. Not flag changes: unchanged stored layers, and every removal-only
   * edit (clearing a slot's `itemId` or `open`, dropping a slot, removing `layers`, removing the rail), so a design with stored
   * layers stays editable and cleanable with the flag off. Details carry the flag name as well as the capability key.
   */
  private assertCurtainLayers(stored: SceneDocument, scene: SceneDocument): void {
    if (this.config.get('CURTAIN_LAYERS_ENABLED')) return;
    if (changedRailLayers(stored.curtainRails, scene.curtainRails)) {
      throw new UnprocessableEntityException({
        code: 'FEATURE_DISABLED',
        message: 'Layered curtain rails are not available yet.',
        details: { feature: 'curtain-layers-v1', flag: 'CURTAIN_LAYERS_ENABLED' },
      });
    }
  }

  /**
   * CV2-25a1: new or changed skirting-v1 content of the baseboard (compared with the stored scene, `changedSkirting`) needs
   * `SKIRTING_ENABLED`. Unchanged stored content and every removal-only edit (dropping a field, an override or the whole
   * baseboard) are always accepted, so a design with stored skirting stays editable and cleanable with the flag off.
   */
  private assertSkirting(stored: SceneDocument, scene: SceneDocument): void {
    if (this.config.get('SKIRTING_ENABLED')) return;
    if (changedSkirting(stored.baseboard, scene.baseboard)) {
      throw new UnprocessableEntityException({
        code: 'FEATURE_DISABLED',
        message: 'Skirting presets are not available yet.',
        details: { feature: 'skirting-v1', flag: 'SKIRTING_ENABLED' },
      });
    }
  }

  /**
   * M9-4 P1c: an item whose origin BECOMES `MATCH` (a new id, or the origin changed) needs `ROOM_MATCH_ENABLED`. Stored matcher items
   * stay saveable (moved, rotated, swapped, removed) with the flag off.
   */
  private assertMatchOrigin(stored: SceneDocument, scene: SceneDocument): void {
    if (this.config.get('ROOM_MATCH_ENABLED')) return;
    const before = new Map(stored.items.map((item) => [item.id, item]));
    const added = scene.items.some((item) => {
      if (item.origin !== 'MATCH') return false;
      const was = before.get(item.id);
      return !was || was.origin !== 'MATCH';
    });
    if (added) {
      throw new UnprocessableEntityException({
        code: 'FEATURE_DISABLED',
        message: 'Placing scanned objects from the catalogue is not available yet.',
        details: { feature: 'match-origin-v1', flag: 'ROOM_MATCH_ENABLED' },
      });
    }
  }

  /**
   * M9-4 P1c (owner decision 2026-11-14: matcher placements do not use the plan quota, so the origin must be earned and stays earned). Every item
   * with origin `MATCH` in the submitted scene must be either KEPT or EARNED, and the design holds at most `MATCH_PLACEMENT_CAP` of them:
   * - kept: the stored item is the same id, `MATCH`, same product and anchor, and it still replaces the SAME scanned object
   *   (`capturedEdits[].replacedByItemId`, compared with the stored edit); moving, rotating or deleting it is free and it survives a missing or
   *   superseded run;
   * - a surface guest (owner decision 2026-11-15: `MATCH`, anchor SURFACE, with a `parentItemId`, and not itself the replacement of a scanned
   *   object) has no replacement of its own and is judged through its parent, which must replace a scanned object (the carrier) of this room.
   *   Kept: same id, `MATCH`, product, anchor and `parentItemId` as stored, and the parent still replaces the same carrier (stored and submitted
   *   links compared). Earned: ROOM_DETECTOR, and a `surface[]` entry of this room's READY, PARTIAL or SUPERSEDED runs has that carrier and names
   *   the product among its candidates (`product` otherwise), and its parent is itself a `MATCH` item of the submitted scene (a counted parent buys no
   *   free guests); an earning guest whose parent fails here fails with it, so one demote-and-retry converges. A kept guest stays lenient about the
   *   parent's origin. Guests count toward the cap, and one host holds at most `MATCH_GUESTS_PER_HOST` of them (`cap`, the ones past the bound listed);
   * - earned: an account with ROOM_DETECTOR, the item replaces a scanned object of THIS room that a READY, PARTIAL or SUPERSEDED matcher run of
   *   this room names in its proposal, and its product is one of that entry's candidates (an entry without candidates, such as a question or a
   *   box that stays, earns nothing: those picks are the user's own placements). Superseded runs count so undo/redo after a room edit works.
   * A detached item, a re-pointed one, a swapped product, a manual placement relabelled `MATCH` all fall to "earned". All failing items are
   * listed at once; the client turns them into MANUAL placements and saves again once, where the normal quota applies.
   * 422 `MATCH_ORIGIN_INVALID {reason: cap | account | not-a-scan-replacement | product, itemIds}`.
   */
  private async assertMatchBacking(userId: string, roomId: string, stored: SceneDocument, scene: SceneDocument, roomDoc: RoomDocument): Promise<void> {
    const refuse = (reason: 'cap' | 'account' | 'not-a-scan-replacement' | 'product', itemIds: readonly string[]) =>
      new UnprocessableEntityException({
        code: 'MATCH_ORIGIN_INVALID',
        message: 'Items placed from a scan match must replace a scanned object of this room.',
        details: { reason, itemIds: itemIds.slice(0, 64) },
      });
    const matched = scene.items.filter((item) => item.origin === 'MATCH');
    if (matched.length > MATCH_PLACEMENT_CAP) throw refuse('cap', matched.map((item) => item.id));
    if (matched.length === 0) return;
    const linkOf = (s: SceneDocument) => new Map((s.capturedEdits ?? []).flatMap((edit) => (edit.replacedByItemId ? [[edit.replacedByItemId, edit.capturedId] as const] : [])));
    const replaces = linkOf(scene);
    const storedLinks = linkOf(stored);
    const before = new Map(stored.items.map((item) => [item.id, item]));
    // A surface guest placed on a carrier's replacement (owner decision 2026-11-15); an item that itself replaces a scanned object is a replacement.
    const isGuest = (item: SceneDocument['items'][number]) => item.anchor === 'SURFACE' && item.parentItemId !== undefined && !replaces.has(item.id);
    // The id whose replacement link backs an item: its own, or its parent's (the carrier's replacement) for a guest.
    const linkIdOf = (item: SceneDocument['items'][number]) => (isGuest(item) ? item.parentItemId! : item.id);
    // Bound per host (P3 review S2): a flat cap of MATCH guests per parent item. The guests past the bound (scene order) are listed, so the editor's
    // demote-and-retry leaves exactly the bound and converges.
    const perHost = new Map<string, string[]>();
    for (const item of matched) if (isGuest(item)) perHost.set(item.parentItemId!, [...(perHost.get(item.parentItemId!) ?? []), item.id]);
    const overBound = [...perHost.values()].flatMap((ids) => ids.slice(MATCH_GUESTS_PER_HOST));
    if (overBound.length > 0) throw refuse('cap', overBound);
    const wasKept = (item: SceneDocument['items'][number]) => {
      const was = before.get(item.id);
      if (was?.origin !== 'MATCH' || was.productId !== item.productId || was.anchor !== item.anchor) return false;
      if (isGuest(item) && was.parentItemId !== item.parentItemId) return false;
      const through = linkIdOf(item);
      return replaces.has(through) && storedLinks.get(through) === replaces.get(through);
    };
    const inRoom = new Set(roomDoc.capturedObjects.map((o) => o.id));
    // Every failing item is collected first, so one refusal lists them all (the editor demotes them in one go and saves again once).
    const failing = new Map<string, 'not-a-scan-replacement' | 'account' | 'product'>();
    const fail = (item: SceneDocument['items'][number], reason: 'not-a-scan-replacement' | 'account' | 'product') => { if (!failing.has(item.id)) failing.set(item.id, reason); };
    for (const item of matched) {
      const captured = replaces.get(linkIdOf(item));
      if (captured === undefined || !inRoom.has(captured)) fail(item, 'not-a-scan-replacement');
    }
    // An EARNING guest also needs a parent that is itself a MATCH item of the submitted scene (P3 review S1: the free guests belong to the matcher's
    // replacement, never to a counted one). A kept guest stays lenient: the editor demotes a swapped host while its guests stay.
    const byId = new Map(scene.items.map((item) => [item.id, item]));
    for (const item of matched) {
      if (!failing.has(item.id) && isGuest(item) && !wasKept(item) && byId.get(item.parentItemId!)?.origin !== 'MATCH') fail(item, 'not-a-scan-replacement');
    }
    const earning = matched.filter((item) => !failing.has(item.id) && !wasKept(item));
    if (earning.length > 0) {
      const user = await this.prisma.user.findUnique({ where: { id: userId }, select: { features: true } });
      if (!user?.features.includes(UserFeature.ROOM_DETECTOR)) {
        for (const item of earning) fail(item, 'account');
      } else {
        // The proposals of this room's runs (the API prunes them to a few rows per room); only an entry's own candidates back a product.
        const runs = await this.prisma.roomMatchRun.findMany({
          where: { roomId, userId, status: { in: ['READY', 'PARTIAL', 'SUPERSEDED'] }, proposal: { not: Prisma.DbNull } },
          select: { proposal: true },
          orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
          take: 10,
        });
        const candidates = new Map<string, Set<string>>();
        // Surface guests: the candidates of every `surface[]` entry that rested on a carrier, keyed by the carrier's captured id.
        const guestCandidates = new Map<string, Set<string>>();
        const collect = (into: Map<string, Set<string>>, id: unknown, list: unknown) => {
          if (typeof id !== 'string') return;
          const set = into.get(id) ?? new Set<string>();
          for (const c of Array.isArray(list) ? (list as { productId?: unknown }[]) : []) if (typeof c?.productId === 'string') set.add(c.productId);
          into.set(id, set);
        };
        for (const run of runs) {
          const proposal = run.proposal as { entries?: unknown; surface?: unknown } | null;
          if (Array.isArray(proposal?.entries)) for (const e of proposal.entries as { capturedId?: unknown; candidates?: unknown }[]) collect(candidates, e?.capturedId, e?.candidates);
          if (Array.isArray(proposal?.surface)) for (const e of proposal.surface as { carrierId?: unknown; candidates?: unknown }[]) collect(guestCandidates, e?.carrierId, e?.candidates);
        }
        // A merged curtain run is placed through its leader only (its other boxes are hidden), so a member scan earns nothing by itself. An entry
        // without candidates (KEEP, a question) earns nothing either: those picks are the user's own placements.
        for (const item of earning) {
          const named = (isGuest(item) ? guestCandidates : candidates).get(replaces.get(linkIdOf(item))!);
          // A carrier (or entry) no run names is not a scan replacement the matcher proposed, for a guest as for a replacement.
          if (!named) fail(item, 'not-a-scan-replacement');
          else if (!named.has(item.productId)) fail(item, 'product');
        }
      }
    }
    // An earning guest whose parent fails (the editor demotes the parent to MANUAL) fails in the same pass: one demote-and-retry then converges.
    for (const item of earning) {
      const parentReason = isGuest(item) ? failing.get(item.parentItemId!) : undefined;
      if (parentReason) fail(item, parentReason);
    }
    if (failing.size > 0) {
      const reasons = [...failing.values()];
      const reason = reasons.includes('not-a-scan-replacement') ? 'not-a-scan-replacement' : reasons.includes('account') ? 'account' : 'product';
      throw refuse(reason, [...failing.keys()]);
    }
  }

  /**
   * LV-8 ADR-1: a new or changed `colorHex` (floor, walls, ceiling, structure finishes, baseboard and its overrides; compared with
   * the stored scene, `changedMaterialColor`) needs `MATERIAL_COLOR_ENABLED`. Unchanged stored colours and every removal-only edit
   * are always accepted, so a design with a stored colour stays editable and cleanable with the flag off.
   */
  private assertMaterialColor(stored: SceneDocument, scene: SceneDocument): void {
    if (this.config.get('MATERIAL_COLOR_ENABLED')) return;
    if (changedMaterialColor(stored, scene)) {
      throw new UnprocessableEntityException({
        code: 'FEATURE_DISABLED',
        message: 'Free colours are not available yet.',
        details: { feature: 'material-color-v1', flag: 'MATERIAL_COLOR_ENABLED' },
      });
    }
  }

  /**
   * LV-8 ADR-1 §5.2 item 3: a new or changed zone of the family (`changedDesignZoneFamilies`: compared per zone id with the stored
   * layer) needs its flag. Unchanged stored zones and every removal-only edit are always accepted, and so is a pure reorder (it can
   * only repaint stored content), so a design with a stored layer stays editable and cleanable with the flag off.
   */
  private assertDesignFamily(stored: SceneDocument, scene: SceneDocument, family: 'zones' | 'walls' | 'openings' | 'wallOpenings'): void {
    const spec = {
      zones: { flag: 'DESIGN_ZONES_ENABLED', feature: 'design-zones-v1', message: 'Floor zones, ceiling zones and ceiling presets are not available yet.' },
      walls: { flag: 'DESIGN_WALLS_ENABLED', feature: 'design-walls-v1', message: 'Wall zones, new walls and joinery are not available yet.' },
      openings: { flag: 'DESIGN_OPENINGS_ENABLED', feature: 'design-openings-v1', message: 'Ceiling openings and designed openings are not available yet.' },
      wallOpenings: { flag: 'DESIGN_WALL_OPENINGS_ENABLED', feature: 'design-wall-openings-v1', message: 'Wall openings are not available yet.' },
    } as const;
    const { flag, feature, message } = spec[family];
    if (this.config.get(flag)) return;
    if (changedDesignZoneFamilies(stored, scene)[family])
      throw new UnprocessableEntityException({ code: 'FEATURE_DISABLED', message, details: { feature, flag } });
  }

  private assertDesignZones(stored: SceneDocument, scene: SceneDocument): void {
    this.assertDesignFamily(stored, scene, 'zones');
  }

  private assertDesignWalls(stored: SceneDocument, scene: SceneDocument): void {
    this.assertDesignFamily(stored, scene, 'walls');
  }

  private assertDesignOpenings(stored: SceneDocument, scene: SceneDocument): void {
    this.assertDesignFamily(stored, scene, 'openings');
  }

  private assertDesignWallOpenings(stored: SceneDocument, scene: SceneDocument): void {
    this.assertDesignFamily(stored, scene, 'wallOpenings');
  }

  /**
   * LV-8 ADR-1 §2.1 / §3.2-§3.3: the layer's own refusals on a save, as 422 with the issue's code (`DESIGN_ZONES_OVER_CAP`,
   * `DESIGN_VERTEX_LIMIT`, `DESIGN_ZONES_TOO_LARGE`, `DESIGN_ZONE_ID_DUPLICATE`, `DESIGN_ZONE_OVERLAPS_FACT` naming the scanned area,
   * `DESIGN_ZONE_OUTSIDE_ROOM`, `DESIGN_ZONE_ORPHAN`, ..., and `DESIGN_CEILING_CONCEPT_CONFLICT` for any new or changed ceiling
   * preset while Q4 is open). Only BLOCKs: a zone kept as stored (a later room edit broke it) only warns in the validation and
   * never refuses a save. The same issues also reach the editor through `validateScene`.
   */
  private assertDesignLayer(stored: SceneDocument, scene: SceneDocument, designedRoom: RoomDocument, openingEnv?: CeilingOpeningEnv): void {
    if (!scene.designZones?.length) return;
    const blocking = designLayerIssues(scene.designZones, designOf(effectiveRoom(designedRoom, scene)), stored.designZones, openingEnv).filter((i) => i.severity === 'BLOCK');
    const first = blocking[0];
    if (!first) return;
    throw new UnprocessableEntityException({
      code: first.code,
      message: first.message,
      details: { ...(first.zoneIds.length ? { zoneIds: first.zoneIds } : {}), ...first.details },
    });
  }

  /**
   * MOD-1a §5: every BLOCK of the composition rules (`compositionIssues`, with the stored scene's baseline under the same
   * catalogue) refuses the save with its code, before the quota (members are free on structural validity alone), as `assertConfiguredItems` does for `CONFIG_*`. Unchanged
   * compositions only warn where the engine downgrades them (a stored composition of an unknown system included).
   */
  private assertCompositions(stored: SceneDocument, scene: SceneDocument, { modular, visible }: SceneCatalogue): void {
    if (!hasModularContent(scene)) return;
    // No `room`: only COMPOSITION_UNEVEN_FLOOR reads it, and that is always a WARNING (never a refusal).
    const context = { visibleProductIds: visible };
    const blocks = compositionIssues(scene, modular, modularBaselineOf(stored, modular, context), context).filter(
      (issue) => issue.severity === 'BLOCK',
    );
    const code = COMPOSITION_REFUSALS.find((c) => blocks.some((issue) => issue.code === c));
    if (!code) return;
    const refused = blocks.filter((issue) => issue.code === code);
    throw new UnprocessableEntityException({
      code,
      message: refused[0]!.message,
      details: {
        compositionIds: [...new Set(refused.map((issue) => String(issue.details?.compositionId)))],
        itemIds: [...new Set(refused.flatMap((issue) => issue.itemIds))].slice(0, 10),
      },
    });
  }

  /**
   * CV3-01a Part E: new or changed custom-furniture content needs `CUSTOM_FURNITURE_ENABLED`; unchanged stored content
   * stays saveable, so turning the flag off never blocks autosave. CV3-01b §6.2: an item whose product is a
   * configurable template is custom-furniture content even without CV3 fields (so the flag applies), and a new or
   * changed one must carry a `config` (422 `CONFIG_REQUIRED`). The template and revision checks of configured items
   * follow the catalogue load (`assertConfiguredItems`, 01b-2).
   */
  private async assertCustomFurniture(stored: SceneDocument, scene: SceneDocument): Promise<void> {
    const templates = await this.templateProductIds(scene);
    const changed = changedCustomFurniture(stored, scene, templates);
    if (!changed.items.length && !changed.runs.length) return;
    if (!this.config.get('CUSTOM_FURNITURE_ENABLED')) throw this.featureDisabled('custom-furniture-v1', 'Custom furniture is not available yet.');
    const unconfigured = changed.items.filter((item) => !item.config && templates.has(item.productId));
    if (unconfigured.length)
      throw new UnprocessableEntityException({
        code: 'CONFIG_REQUIRED',
        message: 'A configurable module needs its size and options.',
        details: { itemIds: unconfigured.slice(0, 10).map((item) => item.id) },
      });
  }

  /**
   * CV3-09 (review R3): new or changed storage content needs `CUSTOM_STORAGE_ENABLED` (422 `FEATURE_DISABLED
   * {feature: 'custom-furniture-v3'}`): an item whose template is a storage module type (a filler or end panel carries no
   * `interior`, so the capability alone would miss it), or any item with a new or changed `config.interior`. Unchanged
   * stored storage content stays saveable, so turning the flag off never blocks autosave. The flag also needs
   * `CUSTOM_FURNITURE_ENABLED` (the env schema refuses the other combination at boot; checked here as well).
   */
  private async assertCustomStorage(stored: SceneDocument, scene: SceneDocument): Promise<void> {
    const storage = await this.storageTemplateProductIds(scene);
    const changed = changedCustomFurniture(stored, scene, storage).items.filter((item) => item.config?.interior !== undefined || storage.has(item.productId));
    if (!changed.length) return;
    if (!this.config.get('CUSTOM_STORAGE_ENABLED') || !this.config.get('CUSTOM_FURNITURE_ENABLED'))
      throw this.featureDisabled('custom-furniture-v3', 'Storage systems are not available yet.');
  }

  /**
   * CV3-09s: an item whose `shelf` is new or changed (a new id with one, or another zone/cell) needs `CUSTOM_STORAGE_ENABLED` and
   * `CUSTOM_FURNITURE_ENABLED` (422 `FEATURE_DISABLED {feature: 'storage-shelf-v1'}`). Stored shelf guests stay saveable with the flag
   * off (moved within their cell, removed, or taken off the shelf).
   */
  private assertShelfHosting(stored: SceneDocument, scene: SceneDocument): void {
    if (this.config.get('CUSTOM_STORAGE_ENABLED') && this.config.get('CUSTOM_FURNITURE_ENABLED')) return;
    const before = new Map(stored.items.map((item) => [item.id, item.shelf]));
    const changed = scene.items.some((item) => {
      if (item.shelf === undefined) return false;
      const was = before.get(item.id);
      return was === undefined || was.zone !== item.shelf.zone || was.cell !== item.shelf.cell;
    });
    if (changed) throw this.featureDisabled('storage-shelf-v1', 'Placing items on storage shelves is not available yet.');
  }

  /**
   * CV3-10 (spec §5): a wall zone whose `panel` or `recesses` is new or changed, or a new `lighting.builtInLedOn` value, needs
   * `WALL_TREATMENTS_ENABLED` (422 `FEATURE_DISABLED {feature: 'wall-treatments-v1', flag}`). The zone itself is a WALL_ZONE, so
   * `assertDesignWalls` also asks for DESIGN_WALLS_ENABLED. Stored treatments stay saveable with the flag off; removal is always accepted.
   */
  private assertWallTreatments(stored: SceneDocument, scene: SceneDocument): void {
    if (this.config.get('WALL_TREATMENTS_ENABLED')) return;
    if (changedWallTreatments(stored, scene))
      throw new UnprocessableEntityException({
        code: 'FEATURE_DISABLED',
        message: 'Wall panels, niches and built-in LED are not available yet.',
        details: { feature: 'wall-treatments-v1', flag: 'WALL_TREATMENTS_ENABLED' },
      });
  }

  /**
   * S1-01 (spec §3): a saved camera whose `id` is not in the stored scene, or whose entry differs from the stored one with the
   * same id, needs `SAVED_CAMERAS_ENABLED` (422 `FEATURE_DISABLED {feature: 'saved-cameras-v1', flag}`). Stored cameras stay
   * saveable with the flag off; deletion and reordering are always accepted. The comparison ignores key order.
   */
  private assertSavedCameras(stored: SceneDocument, scene: SceneDocument): void {
    if (this.config.get('SAVED_CAMERAS_ENABLED')) return;
    const was = new Map((stored.cameras ?? []).map((c) => [c.id, c] as const));
    if ((scene.cameras ?? []).some((c) => { const prev = was.get(c.id); return prev === undefined || !isDeepStrictEqual(prev, c); }))
      throw new UnprocessableEntityException({
        code: 'FEATURE_DISABLED',
        message: 'Saved cameras are not available yet.',
        details: { feature: 'saved-cameras-v1', flag: 'SAVED_CAMERAS_ENABLED' },
      });
  }

  /**
   * PRO-V2-12: a point that is new or not exactly as stored, a new control, and a switch, light, `outside` or `notLights` entry that was not
   * there need `ELECTRICAL_PLAN_ENABLED`. Any part of what is stored stays saveable, so a deleted lamp can take its link along.
   */
  private assertElectrical(stored: SceneDocument, scene: SceneDocument): void {
    if (this.config.get('ELECTRICAL_PLAN_ENABLED') || !changedElectrical(stored, scene)) return;
    throw new UnprocessableEntityException({
      code: 'FEATURE_DISABLED',
      message: 'Electrical points are not available yet.',
      details: { feature: 'electrical-points-v1', flag: 'ELECTRICAL_PLAN_ENABLED' },
    });
  }

  /** PRO-V2-12 §4: how much one design may hold; one that was over a limit already may keep that. Links that lead nowhere and points without a wall never refuse a save. */
  private assertElectricalLimits(stored: SceneDocument, scene: SceneDocument): void {
    const issue = electricalSaveIssue(stored, scene);
    if (!issue) return;
    const message = {
      ELECTRICAL_LIMIT: 'The design has more electrical points, groups or linked lights than one design can hold.',
      ELECTRICAL_TOO_LARGE: 'The electrical points and links are too large to save.',
      ELECTRICAL_DUPLICATE_ID: 'Two electrical points or two groups have the same id.',
    }[issue.code];
    throw new UnprocessableEntityException({ ...issue, message });
  }

  /** PRO-V1-8: a new off-platform item (or one swapped in) needs `EXTERNAL_PRODUCTS_ENABLED`; a stored one is kept, moved and removed freely. */
  private assertExternalProducts(stored: SceneDocument, scene: SceneDocument): void {
    if (this.config.get('EXTERNAL_PRODUCTS_ENABLED')) return;
    const was = new Map(stored.items.map((i) => [i.id, i]));
    if (scene.items.some((i) => (isExternalItem(i) || i.external !== undefined) && was.get(i.id)?.productId !== i.productId))
      throw new UnprocessableEntityException({
        code: 'FEATURE_DISABLED',
        message: 'Off-platform products are not available yet.',
        details: { feature: 'external-products-v1', flag: 'EXTERNAL_PRODUCTS_ENABLED' },
      });
  }

  /**
   * S7-02 (Işık-2): a new or changed `FixtureLight.profileId` needs `LIGHT_PROFILES_ENABLED` (422 `FEATURE_DISABLED`).
   * Unchanged stored profiles and removals are always accepted.
   */
  private assertLightProfiles(stored: SceneDocument, scene: SceneDocument): void {
    if (this.config.get('LIGHT_PROFILES_ENABLED')) return;
    const was = new Map((stored.lighting.fixtures ?? []).map((f) => [f.itemId, f.profileId] as const));
    if (
      (scene.lighting.fixtures ?? []).some(
        (f) => f.profileId !== undefined && was.get(f.itemId) !== f.profileId,
      )
    ) {
      throw new UnprocessableEntityException({
        code: 'FEATURE_DISABLED',
        message: 'Light profiles are not available yet.',
        details: { feature: 'light-profiles-v1', flag: 'LIGHT_PROFILES_ENABLED' },
      });
    }
  }

  /**
   * CV3-11 (spec §5): a LIGHT_LINE or STAIR_LIGHT zone, or a wall zone with a recess lighting extra, that is new or changed needs
   * `LIGHT_LINES_ENABLED` (422 `FEATURE_DISABLED {feature: 'light-lines-v1', flag}`). A wall-hosted line or recess extra is also covered by the
   * walls and wall-treatments checks. Stored ones stay saveable with the flag off; removal is always accepted.
   */
  private assertLightLines(stored: SceneDocument, scene: SceneDocument): void {
    if (this.config.get('LIGHT_LINES_ENABLED')) return;
    if (changedLightLines(stored, scene))
      throw new UnprocessableEntityException({
        code: 'FEATURE_DISABLED',
        message: 'Built-in light lines, stair lights and niche lighting are not available yet.',
        details: { feature: 'light-lines-v1', flag: 'LIGHT_LINES_ENABLED' },
      });
  }

  /** CV3-09: the scene's products whose template has a storage module type (one indexed lookup over the distinct product ids). */
  private async storageTemplateProductIds(scene: SceneDocument): Promise<Set<string>> {
    const ids = [...new Set(scene.items.map((i) => i.productId))];
    if (!ids.length) return new Set();
    const rows = await this.prisma.productConfigTemplate.findMany({ where: { productId: { in: ids } }, select: { productId: true, moduleType: true } });
    return new Set(rows.filter((r) => isStorageModuleType(r.moduleType)).map((r) => r.productId));
  }

  /**
   * CV3-01b §6.3: a new or changed configured item must name a template (`CONFIG_TEMPLATE_UNKNOWN`; a DRAFT line's
   * template is unknown, review S5) of an ACTIVE line whose product is placeable (`CONFIG_LINE_UNAVAILABLE`), pin its current revision (`CONFIG_REVISION_STALE
   * {currentRev}`) and resolve against it with non-hidden options (`CONFIG_INVALID {itemId, reasons}`). The shared
   * engine rule (`templateIssues`) decides; unchanged items only warn (`CONFIG_REVISION_RETIRED`, in the validation).
   */
  private assertConfiguredItems(stored: SceneDocument, scene: SceneDocument, { templates, dims }: SceneCatalogue): void {
    const blocks = templateIssues(scene, templates, dims, customFurnitureBaselineOf(stored, templates)).filter(
      (issue) => issue.severity === 'BLOCK' && (CONFIG_REFUSALS as readonly string[]).includes(issue.code),
    );
    const code = CONFIG_REFUSALS.find((c) => blocks.some((issue) => issue.code === c));
    if (!code) return;
    const refused = blocks.filter((issue) => issue.code === code);
    // Review C5/S9: the details come from the refused issue itself (never from another item that shares its id).
    const first = refused[0]!;
    throw new UnprocessableEntityException({
      code,
      message: first.message,
      details: {
        itemIds: refused.slice(0, 10).map((issue) => issue.itemIds[0]!),
        ...(code === 'CONFIG_REVISION_STALE' || code === 'CONFIG_INVALID' ? { itemId: first.itemIds[0] } : {}),
        ...(code === 'CONFIG_REVISION_STALE' ? { currentRev: first.details?.currentRev } : {}),
        ...(code === 'CONFIG_INVALID' ? { reasons: configReasonsOf(first).slice(0, 20) } : {}),
      },
    });
  }

  /**
   * CV3-01b §6.2: the scene's products that are configurable templates. One indexed lookup over the distinct product ids
   * (the body limit bounds them); the item cap runs after the flag rule, as in 01a.
   */
  private async templateProductIds(scene: SceneDocument): Promise<Set<string>> {
    const ids = [...new Set(scene.items.map((i) => i.productId))];
    if (!ids.length) return new Set();
    const rows = await this.prisma.productConfigTemplate.findMany({ where: { productId: { in: ids } }, select: { productId: true } });
    return new Set(rows.map((r) => r.productId));
  }

  /**
   * Catalog snapshot for the products in a scene: dimensions for validation, prices for the summary.
   * `dims` carries the CV2-09a1 resolved recess fields (inert 0 / false / null while `RECESS_ENABLED` is
   * off) built by the shared `productDimsOf`; `recess` is the same slice per product, derived from `dims`.
   * Placed items resolve to OBJECT products only (a SURFACE id among `scene.items` stays unknown, BLOCK);
   * surface materials resolve to priced SURFACE rows (CV2-03r).
   * CV3-01b §6.1 (opt-in, `templates`): the template catalogue of the scene's template products, with the pinned and
   * current revisions and the line option catalogues, built by the engine's `templateCatalogOf` as the editor builds
   * it from the §5 reads. `stored` adds the stored scene's products, so the baseline is judged by the same catalogue.
   */
  async catalogFor(
    scene: SceneDocument,
    productFilter?: ReadonlySet<string>,
    options: { templates?: boolean; stored?: SceneDocument; placedBy?: PlacedBy; external?: ExternalOwner } = {},
  ): Promise<SceneCatalogue> {
    const items = [...scene.items, ...(options.stored?.items ?? [])];
    // Every product the scene refers to (items, surfaces, fitted doors/windows), narrowed to
    // `productFilter` when one is given (a public share shows published products only).
    const ids = [
      ...new Set([...sceneProductIds(scene), ...items.map((i) => i.productId)]),
    ].filter((id) => !productFilter || productFilter.has(id));
    return this.loadCatalogue(ids, scene, items, productFilter, options);
  }

  /**
   * The same snapshot for an explicit id list (AI-04 loads existing and chosen products together). `fixtures` carries the
   * lighting type. No template or modular catalogue: the AI works with plain products.
   */
  async catalogForProductIds(productIds: Iterable<string>, productFilter?: ReadonlySet<string>): Promise<CatalogSnapshot> {
    const ids = [...new Set(productIds)].filter((id) => !productFilter || productFilter.has(id));
    const { dims, priced, recess, fixtures } = await this.loadCatalogue(ids, undefined, [], productFilter, {});
    return { dims, priced, recess, fixtures };
  }

  /**
   * P3-7 S4: ONE catalogue load for several scenes (the member designs of a home design set): the union of the item, surface and opening product
   * ids, the template catalogue over all items (each scene is its own stored baseline, as in `GET /designs/:id`) and the modular catalogue for all
   * the compositions. A product used by several rooms is read once.
   */
  async catalogForScenes(scenes: readonly SceneDocument[], productFilter?: ReadonlySet<string>, external: ExternalOwner = 'none'): Promise<SceneCatalogue> {
    const items = scenes.flatMap((scene) => scene.items);
    const ids = [
      ...new Set([...items.map((i) => i.productId), ...scenes.flatMap((scene) => [...surfaceProductIds(scene), ...openingProductIds(scene)])]),
    ].filter((id) => !productFilter || productFilter.has(id));
    return this.loadCatalogue(ids, undefined, items, productFilter, { templates: true, scenes, external });
  }

  /**
   * One modular catalogue for several stored scenes: the compositions of all of them, each scene being its own stored baseline (as
   * `GET /designs/:id` loads it), in one pass of the provider's `forScene`.
   */
  private modularForScenes(scenes: readonly SceneDocument[], productFilter?: ReadonlySet<string>): Promise<ModularCatalog> {
    const merged = { compositions: scenes.flatMap((s) => s.compositions ?? []) } as unknown as SceneDocument;
    return this.modularCatalogs.forScene(merged, merged, productFilter);
  }

  /**
   * P3-7 S4: the cost of one design against a catalogue loaded by `catalogForScenes` / `catalogFor`, exactly what `evaluate` returns as `cost`
   * (the run lines from the same derivation) without the validation pass and without the skylight environment (neither feeds a price).
   * `roomDoc` is the room as designed (`effectiveRoom`).
   */
  costOf(roomDoc: RoomDocument, scene: SceneDocument, catalogue: Pick<SceneCatalogue, 'dims' | 'priced' | 'templates' | 'external'>): CostSummary {
    const { dims, priced, templates, external } = catalogue;
    const runLines = scene.kitchenRuns?.length ? this.runsOf(roomDoc, scene, dims, templates, customFurnitureBaselineOf(scene, templates).runPoses).runLines : [];
    return summarizeCost(scene, priced, roomDoc, templates, dims, { runLines, external });
  }

  /** The run derivation and its parts and cost lines, once (`evaluate` and `costOf` share it, so a price and a validation never disagree). */
  private runsOf(
    roomDoc: RoomDocument,
    scene: SceneDocument,
    dims: SceneCatalogue['dims'],
    templates: TemplateCatalog,
    runPoses: ReturnType<typeof customFurnitureBaselineOf>['runPoses'],
  ): { parts: ReturnType<typeof runParts>; runLines: RunCostLine[] } {
    const { scene: derived, layout } = deriveRuns(roomDoc, scene, dims, templates, scene, runPoses);
    const parts = runParts(roomDoc, derived, layout, templates, dims);
    return { parts, runLines: runCostLinesOf(derived, layout, parts, templates, dims) };
  }

  private async loadCatalogue(
    allIds: string[],
    scene: SceneDocument | undefined,
    items: SceneDocument['items'],
    productFilter: ReadonlySet<string> | undefined,
    options: { templates?: boolean; stored?: SceneDocument; placedBy?: PlacedBy; scenes?: readonly SceneDocument[]; external?: ExternalOwner },
  ): Promise<SceneCatalogue> {
    const ids = allIds.filter((id) => !isExternalProductId(id));
    const external = options.external && options.external !== 'none' ? await this.externalProductsOf(options.external.ownerId, items.map((i) => i.productId)) : undefined;
    const recessOn = this.config.get('RECESS_ENABLED');
    const rows = ids.length
      ? await this.prisma.product.findMany({
          where: { id: { in: ids }, deletedAt: null },
          include: CATALOGUE_PRODUCT_INCLUDE,
        })
      : [];
    const dims = new Map<string, ProductDims>();
    const priced = new Map<string, PricedProduct>();
    const recess = new Map<string, ProductRecessFields>();
    const fixtures = new Map<string, FixtureDims>();
    const shown = new Set<string>();
    // GENEL-25: besides offered products a save or check may name what the stored design holds and what this person placed in it before (an
    // undo after the removal was saved). Any other is unknown to it, like an id that does not exist (UNKNOWN_PRODUCT, no name, no price).
    // A template product keeps its own CONFIG_* rules.
    const held = options.stored ? new Set(sceneProductIds(options.stored)) : undefined;
    const foreign = held ? rows.filter((p) => !offered(p) && !p.configTemplate && !held.has(p.id)).map((p) => p.id) : [];
    const placed = options.placedBy ? await placedInOwnDesigns(this.prisma, options.placedBy.userId, foreign, options.placedBy.designId) : new Set<string>();
    const unknown = new Set(foreign.filter((id) => !placed.has(id)));
    for (const p of rows) {
      // Same visibility as the public catalogue (PUBLIC_WHERE): a taken-down product or an unapproved vendor prices
      // nothing new. CV3-01b §3.3: a platform template product of an ACTIVE line is let back in (`placeable`).
      const visible = placeable(p);
      if (visible) shown.add(p.id);
      if (unknown.has(p.id)) continue;
      if (p.kind === 'SURFACE') {
        priced.set(p.id, pricedProductOf(p, visible));
        continue;
      }
      const placement = productPlacement(p, p.category.placementRule);
      const { currentValidated, ...resolved } = assembleRecess({ enabled: recessOn, isBundle: p.isBundle, rule: p.category.placementRule, assets: p.assets });
      // The one mapping to engine dims, shared with the web editor (`productDimsOf`). The query already
      // returns only the strict current VALIDATED row, so it is both the geometry and the recess source.
      const paramSpec = paramSpecOf(p.paramSpec);
      const entry = productDimsOf({
        id: p.id,
        width: p.width,
        depth: p.depth,
        height: p.height,
        anchorType: p.anchorType,
        allowedAnchors: placement.allowedAnchors,
        carriesItems: placement.carriesItems,
        softHostGuests: placement.softHostGuests,
        softHostSeatFraction: placement.softHostSeatFraction,
        name: p.name,
        categorySlug: p.category.slug,
        // Task 61 review (C2): rod-hung vs flush ceiling fixtures for the headroom warnings, as on the web.
        fixtureType: p.fixtureType,
        categoryId: p.categoryId,
        asset: p.assets[0],
        acceptsRecessed: placement.acceptsRecessed,
        resolvedRecessDepth: resolved.resolvedRecessDepth,
        recessEligible: resolved.recessEligible,
        recessPlacementReason: resolved.recessPlacementReason,
        // 66-E E0: the asset's drape/fold metadata rides along; `drapeEnabled` follows `BEDDING_DRAPE_ENABLED`, so dims stay flat while it is off.
        currentValidatedAsset: currentValidated ? { ...currentValidated, ...drapeFieldsOf(currentValidated) } : null,
        drapeEnabled: this.config.get('BEDDING_DRAPE_ENABLED'),
        paramSpec,
        // CV2-21 21a0: the curtain type, as on the web (`productDimsOf` uses it only in the perde leaf); no server rule depends on it.
        curtain: curtainSpecOf(p.curtain, p.category.slug),
        // CV2-16d0c: a door/window product carries its spec, so the engine can tell it from an item and judge the fit.
        opening: p.opening
          ? { ...p.opening, stackHint: p.opening.stackHint === 'LEFT' || p.opening.stackHint === 'RIGHT' ? p.opening.stackHint : null }
          : null,
        // CV2-16g1b-1a-i: the web's `available`; a delisted sliding product keeps its arc in validation as in the editor.
        available: visible,
      });
      dims.set(p.id, entry);
      recess.set(p.id, recessFieldsOf(entry));
      fixtures.set(p.id, { productId: p.id, fixtureType: p.fixtureType, width: p.width, depth: p.depth, height: p.height, anchorType: p.anchorType });
      priced.set(p.id, pricedProductOf(p, visible, paramSpec));
    }
    const [templates, modular] = await Promise.all([
      options.templates ? this.templateCatalogFor(rows, items) : new Map(),
      // MOD-1a §5: always a catalogue (empty when no system is loaded), never absent: the engine fails open without one. The
      // provider is asked only when the submitted or the stored scene holds modular content.
      options.scenes
        ? options.scenes.some(hasModularContent)
          ? this.modularForScenes(options.scenes, productFilter)
          : Promise.resolve<ModularCatalog>(new Map())
        : scene && (hasModularContent(scene) || (options.stored && hasModularContent(options.stored)))
          ? this.modularCatalogs.forScene(scene, options.stored, productFilter)
          : Promise.resolve<ModularCatalog>(new Map()),
    ]);
    return {
      // PRO-V1-8: the sizes of the off-platform items; the stored items first, so a client's own block never decides a size (the save re-stamps it).
      dims: withExternalDims(dims, [...(options.stored?.items ?? []), ...items], external),
      priced, recess, fixtures, templates, modular, visible: shown, offered: new Set(rows.filter(offered).map((p) => p.id)),
      ...(external ? { external } : {}),
    };
  }

  /** PRO-V1-8: this owner's rows behind the `external:` ids among the given product ids. No query without such ids. */
  async externalProductsOf(ownerId: string, productIds: Iterable<string>): Promise<Map<string, ExternalCatalogueRow>> {
    const ids = externalUuidsOf(productIds);
    if (!ids.length) return new Map();
    const rows = await this.prisma.externalProduct.findMany({ where: { id: { in: ids }, project: { userId: ownerId } } });
    return new Map(rows.map((p) => [externalProductId(p.id), {
      projectId: p.projectId, name: p.name, kind: p.kind, anchor: p.anchor, width: p.width, depth: p.depth, height: p.height,
      price: p.price === null ? null : Number(p.price),
    }]));
  }

  /**
   * CV3-01b §6.1: the template catalogue of the loaded rows: one query for the pinned and current revisions the items
   * need, one for the line option catalogues. Same rows and same builder as the editor's §5 reads.
   */
  private async templateCatalogFor(
    rows: (Parameters<typeof placeable>[0] & { id: string; kind: string; configTemplate: Parameters<typeof toTemplateRef>[0] | null })[],
    items: SceneDocument['items'],
  ): Promise<TemplateCatalog> {
    // Review S5: a DRAFT line's templates are unpublished; the batch serves them with `configTemplate: null`, so the
    // editor does not know them as templates. The server leaves them out of its catalogue too, so both sides agree
    // (a configured item of a DRAFT line is CONFIG_TEMPLATE_UNKNOWN on both).
    const products = rows.flatMap((p) =>
      p.kind !== 'SURFACE' && p.configTemplate && p.configTemplate.line.status !== 'DRAFT'
        ? [{ id: p.id, available: placeable(p), configTemplate: toTemplateRef(p.configTemplate) }]
        : [],
    );
    if (!products.length) return new Map();
    const pairs = templateRevisionPairs(items, new Map(products.map((p) => [p.id, p.configTemplate])));
    const [revisions, lines] = await Promise.all([
      // Review S3: exactly the pairs the catalogue uses (never every revision of every template in the scene).
      pairs.length
        ? this.prisma.productConfigTemplateRev.findMany({
            where: { OR: pairs.map(({ productId, rev }) => ({ productId, rev })) },
            select: { productId: true, rev: true, payloadVersion: true, payload: true },
          })
        : [],
      // CV3-02a review 1: the carcass defaults too, so feasibility runs on the line's own carcass as in the editor.
      this.prisma.configLine.findMany({
        where: { id: { in: [...new Set(products.map((p) => p.configTemplate.lineId))] } },
        select: { id: true, options: true, carcassDefaults: true },
      }),
    ]);
    return templateCatalogOf({ products, revisions, lines });
  }

  /**
   * `stored` is the design as saved now; its (productId, anchor) per item is the compat baseline.
   * `productFilter` narrows the catalogue to published products (a public share). `catalogue` is the snapshot the
   * caller already loaded (save and check: one load, CV3-01b §6.3).
   */
  async evaluate(
    roomId: string,
    scene: SceneDocument,
    stored: SceneDocument,
    productFilter?: ReadonlySet<string>,
    catalogue?: SceneCatalogue,
    loadedRoom?: RoomDocument,
    openingEnv?: CeilingOpeningEnv,
  ) {
    const roomDoc = loadedRoom ?? effectiveRoom(RoomDocumentSchema.parse((await this.prisma.room.findUniqueOrThrow({ where: { id: roomId } })).document), scene);
    const { dims, priced, templates, modular, visible, external } = catalogue ?? (await this.catalogFor(scene, productFilter, { templates: true, stored }));
    const baseline = customFurnitureBaselineOf(stored, templates);
    // CV3-04b review (security 2, n-7): the run parts once, from the derivation `validateScene` makes (same memory), for
    // both the W issues and the run lines.
    let parts: ReturnType<typeof runParts> | undefined;
    let runLines: RunCostLine[] = [];
    if (scene.kitchenRuns?.length) {
      ({ parts, runLines } = this.runsOf(roomDoc, scene, dims, templates, baseline.runPoses));
    }
    // LV-8g: loaded here for the callers that did not (AI evaluate); only a design with a skylight pays for it.
    const env = openingEnv ?? (hasSkylight(scene) ? await this.ceilingOpeningEnv(roomId) : undefined);
    const validation = validateScene(roomDoc, scene, dims, {
      ...this.validationOptions(roomDoc, stored, dims, templates, { catalog: modular, visible }, env),
      ...(parts ? { runParts: parts } : {}),
    });
    // CV3-04b §7: the run lines (no price, no vendor) with their recess cutouts named by the dims.
    const cost = summarizeCost(scene, priced, roomDoc, templates, dims, { runLines, external });
    return { validation, cost, dims };
  }

  /**
   * The validator options of a save or check against `roomDoc` (also the 61-H re-check under the locked room, which
   * leaves `runParts` to `validateScene`).
   */
  private validationOptions(
    roomDoc: RoomDocument,
    stored: SceneDocument,
    dims: ReadonlyMap<string, ProductDims>,
    templates: TemplateCatalog | null | undefined,
    modular: { catalog: ModularCatalog; visible: ReadonlySet<string> },
    openingEnv?: CeilingOpeningEnv,
  ): ValidationOptions {
    return {
      previousAnchors: previousAnchorsOf(stored),
      previousSurfaceBindings: previousSurfaceBindingsOf(stored),
      // CV2-16e0b: a stretch value kept as stored only warns; a new or changed one blocks.
      previousItemParams: itemParamsBaselineOf(stored),
      // CV2-16d0c: the stored door/window products, the baseline of DOOR_SLIDE_CLEARANCE.
      previousOpeningProducts: previousOpeningProductsOf(stored),
      // CV3-03 §6.3: the stored scene's run geometry under the current room, so a room edit on unchanged run content
      // only warns (`runGeometryBaselineOf`).
      previousCustomFurniture: { ...customFurnitureBaselineOf(stored, templates ?? null), geometry: runGeometryBaselineOf(effectiveRoom(roomDoc, stored), stored, dims, templates) },
      // LV-8 ADR-1: the stored layer is the baseline of the layer's issues (a zone kept as stored only warns).
      ...(stored.designZones ? { previousDesignZones: stored.designZones } : {}),
      // LV-8g: the skylight rules (items kept as stored only warn; top storey and stairwell facts). Read only when the layer holds a skylight.
      previousItems: stored.items,
      ...(openingEnv ? { ceilingOpeningEnv: openingEnv } : {}),
      templates: templates ?? undefined,
      // MOD-1a §5: the modular catalogue is always passed (an empty one gives COMPOSITION_SYSTEM_UNKNOWN), and so are the
      // products the reader may see (the public-visibility set of this load).
      modular: modular.catalog,
      previousModular: modularBaselineOf(stored, modular.catalog, { room: effectiveRoom(roomDoc, stored), visibleProductIds: modular.visible }),
      visibleProductIds: modular.visible,
    };
  }

  /** The room's document (AI-04 needs it next to the design). */
  async roomDocument(roomId: string): Promise<RoomDocument> {
    const room = await this.prisma.room.findUniqueOrThrow({ where: { id: roomId } });
    // raw-room: the facts, for callers that pair them with a scene and pass both through effectiveRoom (AI-04 propose and review)
    return RoomDocumentSchema.parse(room.document);
  }

  async owned(userId: string, id: string): Promise<Design> {
    const design = await this.prisma.design.findFirst({ where: { id, userId, deletedAt: null } });
    if (!design) throw new NotFoundException({ code: 'NOT_FOUND', message: 'Design not found.' });
    return design;
  }

  private view(d: Design): DesignView {
    return {
      id: d.id,
      roomId: d.roomId,
      homeId: d.homeId,
      homeDesignId: d.homeDesignId,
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
