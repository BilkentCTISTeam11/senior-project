import { ApiProperty, ApiPropertyOptional, OmitType } from '@nestjs/swagger';
import type { RoomDocument, SceneDocument } from '@keyif/scene-schema';
import type { CaptureCheck, CaptureReport, CaptureStatus, CostSummary, ValidationResult } from '@keyif/scene-engine';
import { CapabilityClass, RoomSource } from '../../generated/prisma/client';
import { ExternalProductResponse } from '../../projects/external-products.dto';
import type { RoomView } from '../rooms.service';
import { ModularPublicMappingResponse } from '../../modular-systems/modular-systems.responses';
import { MODULAR_SYSTEM_KINDS } from '../../modular-systems/modular-systems.dto';
import type { DesignDetail, DesignListItemView, DesignSaveResult, DesignView } from '../designs.service';

export class CaptureCheckTargetResponse {
  @ApiProperty({ enum: ['room', 'wall', 'opening', 'object', 'structure', 'raisedArea', 'ceilingArea'] }) kind!: CaptureCheck['target']['kind'];
  @ApiPropertyOptional() id?: string;
  @ApiPropertyOptional() index?: number;
}
export class CaptureCheckResponse implements CaptureCheck {
  @ApiProperty() key!: string;
  @ApiProperty() code!: string;
  @ApiProperty({ enum: ['INFO', 'ASK', 'REJECT'] }) severity!: CaptureCheck['severity'];
  @ApiProperty({ type: CaptureCheckTargetResponse }) target!: CaptureCheckTargetResponse;
  @ApiProperty({ type: 'object', additionalProperties: { type: 'number' } }) params!: Record<string, number>;
  @ApiProperty() fingerprint!: string;
  @ApiPropertyOptional({ format: 'date-time' }) confirmedAt?: string;
}
export class CaptureReportResponse implements CaptureReport {
  @ApiProperty({ enum: [1] }) version!: 1;
  @ApiProperty({ format: 'date-time' }) checkedAt!: string;
  @ApiProperty() rulesVersion!: number;
  @ApiProperty({ type: [CaptureCheckResponse], maxItems: 50 }) items!: CaptureCheckResponse[];
}

export class RoomResponse implements RoomView {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
  @ApiProperty({ enum: RoomSource }) source!: RoomSource;
  @ApiProperty({ enum: CapabilityClass }) originClass!: CapabilityClass;
  @ApiProperty() isTemplate!: boolean;
  @ApiProperty({ type: String, nullable: true }) templateKey!: string | null;
  @ApiProperty() area!: number;
  @ApiProperty() ceilingHeight!: number;
  @ApiProperty({ type: 'object', additionalProperties: true }) document!: RoomDocument;
  @ApiProperty({ type: String, enum: ['PENDING', 'VALIDATED', 'NEEDS_USER', 'REJECTED'], nullable: true }) captureStatus!: CaptureStatus | null;
  @ApiPropertyOptional({ type: CaptureReportResponse, nullable: true, description: 'GET room detail only; at most 50 items, unconfirmed questions first.' }) captureReport?: CaptureReport | null;
  @ApiProperty() designCount!: number;
  @ApiProperty({ type: String, nullable: true, description: 'P3-0: home of the room; null for templates and legacy rooms without an owner.' }) homeId!: string | null;
  @ApiProperty({ type: String, nullable: true, description: 'P3-0: the room\'s space in its home.' }) spaceId!: string | null;
  @ApiPropertyOptional({ type: 'array', items: { type: 'object', properties: { id: { type: 'string' }, version: { type: 'number' } }, required: ['id', 'version'] }, description: 'PATCH only: the designs of this room the edit rewrote (rails and curtains followed a moved window) and their new versions.' })
  designVersions?: { id: string; version: number }[];
  @ApiPropertyOptional({ type: 'integer', minimum: 1, description: 'P3-4, PATCH only: present only when above 0 - how many stored zones the floor polygon edit dropped because they no longer fit (zones that still fit were clipped to the new floor). Absent when none was dropped.' })
  zonesDropped?: number;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class DesignResponse implements DesignView {
  @ApiProperty() id!: string;
  @ApiProperty() roomId!: string;
  @ApiProperty({ type: String, nullable: true, description: 'P3-0: home of the room\'s space.' }) homeId!: string | null;
  @ApiProperty({ type: String, nullable: true, format: 'uuid', description: 'P3-7: the home design set this design is a member of; null for a standalone design.' }) homeDesignId!: string | null;
  @ApiProperty() name!: string;
  @ApiProperty() version!: number;
  @ApiProperty() itemCount!: number;
  @ApiProperty({ type: String, nullable: true }) thumbnailUrl!: string | null;
  @ApiProperty({ type: 'object', additionalProperties: true }) scene!: SceneDocument;
  @ApiProperty({ format: 'date-time' }) createdAt!: string;
  @ApiProperty({ format: 'date-time' }) updatedAt!: string;
}

export class DesignListItemResponse extends OmitType(DesignResponse, ['scene'] as const) implements DesignListItemView {}

export class ValidationResponse implements ValidationResult {
  @ApiProperty() ok!: boolean;
  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } }) issues!: ValidationResult['issues'];
  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } }) clearances!: ValidationResult['clearances'];
  @ApiPropertyOptional({ type: 'object', additionalProperties: true, description: 'Present only when ITEM_OVERLAP output or pair checks were capped.' })
  overlapSummary?: ValidationResult['overlapSummary'];
}

export class CostResponse implements CostSummary {
  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } }) surfaceLines!: CostSummary['surfaceLines'];
  @ApiProperty() currency!: string;
  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } }) lines!: CostSummary['lines'];
  @ApiProperty({
    type: 'array', items: { type: 'object', additionalProperties: true },
    description: 'CV3-01b: configured modules for a quote {itemId, productId, name, lineId, moduleType, width, height, depth, templateRev, runId?}; no price, no vendor.',
  })
  configuredLines!: CostSummary['configuredLines'];
  @ApiPropertyOptional({
    type: 'array', items: { type: 'object', additionalProperties: true },
    description:
      'CV3-04: kitchen run quantities for a quote {runId, kind, lineId, worktop?: {finish, lengthM, areaM2, slabs, joints, ' +
      'cornerJoints, cutouts: [{guestId, categorySlug}]}, plinth?: {finish, lengthM, returns, returnsLengthM}, cornice?: {finish, ' +
      'lengthM, heightM, returns?, returnsLengthM?}}; no price, no vendor, never in the total. Optional: an older API and a stored share cost lack it.',
  })
  runLines?: CostSummary['runLines'];
  @ApiProperty({ type: 'array', items: { type: 'object', additionalProperties: true } }) vendors!: CostSummary['vendors'];
  @ApiProperty() total!: number;
  @ApiProperty() itemCount!: number;
  @ApiProperty({ type: [String] }) unpriced!: string[];
  @ApiPropertyOptional({
    type: 'object', additionalProperties: true,
    description:
      'PRO-V1-8: off-platform products of the design, for its owner only: {lines: [{productId, name|null, quantity, unitPrice|null, total|null}], subtotal, ' +
      'unpricedCount}. Never part of total, vendors, lines or itemCount; absent when the design has none.',
  })
  external?: CostSummary['external'];
}

export class DesignSaveResponse extends DesignResponse implements DesignSaveResult {
  @ApiProperty({ type: ValidationResponse }) validation!: ValidationResponse;
  @ApiProperty({ type: CostResponse }) cost!: CostResponse;
}

/** The API error body (`HttpExceptionFilter`), as the design write routes return it. */
export class ErrorResponse {
  @ApiProperty() statusCode!: number;
  @ApiProperty({ description: 'Stable machine-readable code, e.g. SCENE_CAPABILITY_REQUIRED' }) code!: string;
  @ApiProperty({ description: 'English, for developers; clients show their own text for the code' }) message!: string;
  @ApiPropertyOptional({ type: 'object', additionalProperties: true }) details?: Record<string, unknown>;
}

export class DesignFeaturesResponse {
  @ApiProperty({ description: 'CV3 custom furniture is enabled in this environment (CUSTOM_FURNITURE_ENABLED).' })
  customFurniture!: boolean;
  @ApiProperty({ description: 'CV3-09 storage systems (wardrobe, bookcase; capability custom-furniture-v3) are enabled in this environment (CUSTOM_STORAGE_ENABLED).' })
  customStorage!: boolean;
  @ApiProperty({ description: 'MOD modular furniture (compositions) is enabled in this environment (MODULAR_ENABLED).' })
  modular!: boolean;
  @ApiProperty({ description: 'CV2 stretchable products and host binding are enabled in this environment (ITEM_PARAMS_ENABLED).' })
  itemParams!: boolean;
  @ApiProperty({ description: 'CV2-21 layered curtain rails are enabled in this environment (CURTAIN_LAYERS_ENABLED).' })
  curtainLayers!: boolean;
  @ApiProperty({ description: 'CV2-25 skirting presets are enabled in this environment (SKIRTING_ENABLED).' })
  skirting!: boolean;
  @ApiProperty({ description: 'LV-8 free colours (material-color-v1) are enabled in this environment (MATERIAL_COLOR_ENABLED).' })
  materialColor!: boolean;
  @ApiProperty({ description: 'LV-8 design layer: floor zones and ceiling presets (design-zones-v1) are enabled in this environment (DESIGN_ZONES_ENABLED).' })
  designZones!: boolean;
  @ApiProperty({ description: 'LV-8 design layer: wall zones, new walls and joinery (design-walls-v1) are enabled in this environment (DESIGN_WALLS_ENABLED).' })
  designWalls!: boolean;
  @ApiProperty({ description: 'LV-8 design layer: ceiling openings and designed openings (design-openings-v1) are enabled in this environment (DESIGN_OPENINGS_ENABLED).' })
  designOpenings!: boolean;
  @ApiProperty({ description: 'LV-8f-4: designed wall openings (a frame-only window or balcony door in one design, design-wall-openings-v1) are enabled in this environment (DESIGN_WALL_OPENINGS_ENABLED).' })
  designWallOpenings!: boolean;
  @ApiProperty({ description: 'LV-8k: a wall\'s typed thickness can be set (WALL_THICKNESS_ENABLED); off, a new or changed thickness is refused (422 FEATURE_DISABLED).' })
  wallThickness!: boolean;
  @ApiProperty({ description: 'CV3-10: wall panels, niches and built-in LED (wall-treatments-v1) are enabled in this environment (WALL_TREATMENTS_ENABLED); writing them also needs designWalls.' })
  wallTreatments!: boolean;
  @ApiProperty({ description: 'S1-01: saving new or changed camera poses (saved-cameras-v1) is enabled in this environment (SAVED_CAMERAS_ENABLED); off, stored cameras can still be restored, kept and deleted.' })
  savedCameras!: boolean;
  @ApiProperty({ description: 'S7-02 (Işık-2): per-fixture light profile selection (light-profiles-v1) is enabled in this environment (LIGHT_PROFILES_ENABLED).' })
  lightProfiles!: boolean;

  @ApiProperty({ description: 'CV3-11: built-in light lines, stair lights and niche lighting extras (light-lines-v1) are enabled in this environment (LIGHT_LINES_ENABLED); niche lighting extras are also wall zone writes and need designWalls and wallTreatments; the server gates the other lines by this flag alone (the web adds the wall flags for wall-hosted ones).' })
  lightLines!: boolean;
  @ApiPropertyOptional({ description: 'PRO-V1-8: off-platform products (external-products-v1) can be placed in this environment (EXTERNAL_PRODUCTS_ENABLED); sent only when on.' })
  externalProducts?: boolean;
  @ApiPropertyOptional({ description: 'PRO-V1-7b: renders of saved cameras can be stored in the client project of the design’s home (PROJECT_RENDERS_ENABLED); sent only when on.' })
  projectRenders?: boolean;
  @ApiPropertyOptional({ description: 'PRO-V2-12: electrical points and their links to lights (electrical-points-v1) can be placed and changed in this environment (ELECTRICAL_PLAN_ENABLED); sent only when on.' })
  electricalPlan?: boolean;
}

export class DesignExternalProjectResponse {
  @ApiProperty() id!: string;
  @ApiProperty() name!: string;
}

/** PRO-V1-8: `GET /designs/:id/external-products`. */
export class DesignExternalProductsResponse {
  @ApiProperty({ type: DesignExternalProjectResponse, nullable: true, description: 'The project the home of this design is in; null without one and while the feature is off' })
  project!: DesignExternalProjectResponse | null;
  @ApiProperty({ type: ExternalProductResponse, isArray: true, description: 'What may be placed: the products of that project, newest first' })
  placeable!: ExternalProductResponse[];
  @ApiProperty({ type: ExternalProductResponse, isArray: true, description: 'The products the saved design already holds, also of a project the home has left; a deleted product is missing' })
  placed!: ExternalProductResponse[];
}

export class DesignDetailResponse extends DesignSaveResponse implements DesignDetail {
  @ApiProperty({ type: DesignFeaturesResponse }) features!: DesignFeaturesResponse;
  @ApiPropertyOptional({
    enum: ['TOP', 'COVERED', 'UNKNOWN'],
    description:
      'LV-8g: whether the room ceiling is open to the sky (top storey of its home, nothing on a higher level above its footprint). A hint only; the server is the authority. Recomputed on every read; present only while DESIGN_OPENINGS_ENABLED is on or the design holds a ceiling opening.',
  })
  ceilingExposure?: 'TOP' | 'COVERED' | 'UNKNOWN';
}

export class DesignCheckResponse {
  @ApiProperty({ type: ValidationResponse }) validation!: ValidationResponse;
  @ApiProperty({ type: CostResponse }) cost!: CostResponse;
}

/** CV2-16d0c: the result of the atomic pick (`POST /designs/:id/opening-product`). */
export class OpeningProductResponse {
  @ApiProperty({ type: DesignDetailResponse, description: 'The design as a save returns it (new version, validation, cost).' })
  design!: DesignDetailResponse;
  @ApiProperty({ type: RoomResponse, description: 'The room after the patch; `designVersions` lists the other designs it rewrote.' })
  room!: RoomResponse;
}

export class DesignModularSystemResponse {
  @ApiProperty() id!: string;
  @ApiProperty({ enum: ['DRAFT', 'ACTIVE', 'HIDDEN'], description: 'A system that is not ACTIVE reports its published revision as `currentRev`.' }) status!: string;
  @ApiProperty({ enum: MODULAR_SYSTEM_KINDS, description: 'MOD-9a: the system kind.' }) kind!: string;
  @ApiProperty() currentRev!: number;
  @ApiProperty({
    type: 'object',
    additionalProperties: { type: 'object', additionalProperties: true },
    description: 'Revision payloads by revision number: the pinned ones and the current one (non-ACTIVE systems: pinned, up to the published revision).',
  })
  revisions!: Record<string, Record<string, unknown>>;
  @ApiProperty({ type: [ModularPublicMappingResponse], description: 'The public mapping fields only; publicly visible products only.' })
  mapping!: ModularPublicMappingResponse[];
}

export class DesignModularCatalogueResponse {
  @ApiProperty({ type: [DesignModularSystemResponse] }) systems!: DesignModularSystemResponse[];
  @ApiProperty({ type: [String], description: 'The ids of the stored scene\'s products the reader may see (what a save validates against).' })
  visibleProductIds!: string[];
}
