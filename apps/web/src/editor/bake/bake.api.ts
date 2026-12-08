import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { api, apiUpload } from '../../api/client';

/** S7-03 (Işık-3): API client and deterministic scene signature for client-baked lightmaps. */

export interface BakeManifest {
  version: 1;
  day: { shellExposure: number; itemsExposure: number };
  night: { shellExposure: number; itemsExposure: number };
  shellCharts: { key: string; u0: number; v0: number; u1: number; v1: number }[];
  itemCharts: { key: string; u0: number; v0: number; u1: number; v1: number }[];
  samplesPerTexel: number;
  durationMs: number;
  nightHasLitFixtures: boolean;
}

export interface DesignBakeRecord {
  id: string;
  designId: string;
  designVersion: number;
  sceneSignature: string;
  resolution: number;
  itemResolution: number;
  manifest: BakeManifest;
  dayShellUrl: string;
  dayItemsUrl: string | null;
  nightShellUrl: string;
  nightItemsUrl: string | null;
  totalBytes: number;
  createdAt: string;
}

export interface DesignBakesListResponse {
  bakes: DesignBakeRecord[];
  limits: { maxResolution: number; maxPerDesign: number };
}

export async function listDesignBakes(designId: string): Promise<DesignBakesListResponse> {
  return api<DesignBakesListResponse>(`/designs/${designId}/bakes`);
}

export async function uploadDesignBake(params: {
  designId: string;
  designVersion: number;
  sceneSignature: string;
  resolution: number;
  itemResolution: number;
  manifest: BakeManifest;
  dayShell: Blob;
  nightShell: Blob;
  dayItems?: Blob | null;
  nightItems?: Blob | null;
}): Promise<DesignBakeRecord> {
  const form = new FormData();
  form.append(
    'meta',
    JSON.stringify({
      designVersion: params.designVersion,
      sceneSignature: params.sceneSignature,
      resolution: params.resolution,
      itemResolution: params.itemResolution,
      manifest: params.manifest,
    }),
  );
  form.append('dayShell', params.dayShell, 'day-shell.webp');
  form.append('nightShell', params.nightShell, 'night-shell.webp');
  if (params.dayItems && params.nightItems) {
    form.append('dayItems', params.dayItems, 'day-items.webp');
    form.append('nightItems', params.nightItems, 'night-items.webp');
  }
  return apiUpload<DesignBakeRecord>(`/designs/${params.designId}/bakes`, form);
}

export async function deleteDesignBake(designId: string, bakeId: string): Promise<void> {
  await api<void>(`/designs/${designId}/bakes/${bakeId}`, { method: 'DELETE' });
}

function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>)
    .filter(([, v]) => v !== undefined)
    .sort(([a], [b]) => a.localeCompare(b));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
}

/**
 * Deterministic 64-char SHA-256 scene signature over room geometry, placed items & transforms,
 * materials, and lighting/profile settings (shared foundation for Işık-4 invalidation).
 */
export async function computeSceneBakeSignature(
  room: Pick<RoomDocument, 'floorPolygon' | 'ceilingHeight' | 'openings' | 'structures'>,
  scene: Pick<
    SceneDocument,
    'items' | 'floor' | 'defaultWall' | 'ceiling' | 'walls' | 'structureFinishes' | 'designZones' | 'lighting' | 'openings'
  >,
): Promise<string> {
  const payload = stableJson({
    v: 1,
    room: {
      floorPolygon: room.floorPolygon,
      ceilingHeight: room.ceilingHeight,
      openings: room.openings,
      structures: room.structures ?? [],
    },
    scene: {
      items: [...scene.items]
        .map((i) => ({
          id: i.id,
          productId: i.productId,
          variantId: i.variantId,
          position: i.position,
          rotationY: i.rotationY,
          anchor: i.anchor,
          params: i.params ?? null,
        }))
        .sort((a, b) => a.id.localeCompare(b.id)),
      floor: scene.floor,
      defaultWall: scene.defaultWall,
      ceiling: scene.ceiling,
      walls: scene.walls,
      structureFinishes: scene.structureFinishes ?? [],
      designZones: scene.designZones ?? [],
      openings: scene.openings ?? [],
      lighting: {
        exterior: scene.lighting.exterior ?? null,
        defaultSpotsOn: scene.lighting.defaultSpotsOn ?? true,
        builtInLedOn: scene.lighting.builtInLedOn ?? true,
        fixtures: [...(scene.lighting.fixtures ?? [])].sort((a, b) => a.itemId.localeCompare(b.itemId)),
      },
    },
  });
  const bytes = new TextEncoder().encode(payload);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
