import { canonicalBakePayload } from '@keyif/scene-engine';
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

/**
 * S7-04 (Işık-4): Deterministic 64-char SHA-256 scene signature over all lighting-affecting
 * room geometry, placed items & transforms, materials, and lighting/profile settings.
 */
export async function computeSceneBakeSignature(
  room: Partial<RoomDocument>,
  scene: Partial<SceneDocument>,
): Promise<string> {
  const payload = canonicalBakePayload(room, scene);
  const bytes = new TextEncoder().encode(payload);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
