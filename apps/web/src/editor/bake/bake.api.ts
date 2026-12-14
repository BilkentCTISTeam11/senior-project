import { canonicalBakePayload } from '@keyif/scene-engine';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { api, apiUpload } from '../../api/client';

/** S7-03 (Işık-3): API client and deterministic scene signature for client-baked lightmaps. */

/** S7-03 chart: the box-projected rectangle (v1 bakes). */
export interface LightmapChartV1 {
  key: string;
  u0: number;
  v0: number;
  u1: number;
  v1: number;
}

/** S7-06b/c: how a v2 chart's uv1 is computed (recorded by the baker, never re-decided by the binder). */
export type LightmapChartUv =
  | { uv: 'box' }
  | { uv: 'planar'; axisU: [number, number, number]; axisV: [number, number, number] }
  | { uv: 'charts' }
  | { uv: 'mesh' };

/** A chart as either version stores it; v1 charts carry no `uv` (= box). */
export interface LightmapChart extends LightmapChartV1 {
  uv?: LightmapChartUv['uv'];
  axisU?: [number, number, number];
  axisV?: [number, number, number];
  /** Chart size in atlas pixels (unwrapper gutters). */
  pw?: number;
  ph?: number;
  /** Vertex count of the receiver's non-indexed geometry; the binder skips a mismatching mesh. */
  vc?: number;
}

/** S7-03 manifest: `lightMapIntensity = exposureScale` per atlas, box UVs. Still read for bakes made before S7-06. */
export interface BakeManifestV1 {
  version: 1;
  day: { shellExposure: number; itemsExposure: number };
  night: { shellExposure: number; itemsExposure: number };
  shellCharts: LightmapChartV1[];
  itemCharts: LightmapChartV1[];
  samplesPerTexel: number;
  durationMs: number;
  nightHasLitFixtures: boolean;
}

/** One time of day of a v2 bake. */
export interface BakeTimeOfDayV2 {
  /** k: lux to display irradiance. */
  displayExposure: number;
  /** Area-weighted log-average room-facing shell irradiance (lux); 0 for a black scene. */
  keyIrradiance: number;
  /**
   * S7-07a: the bake's adaptation share (displayed key / `BAKE_DISPLAY_TARGET`): 1 by day, the night factor at night, 0
   * when black. Optional: the baked camera falls back to the legibility rig when it is missing.
   */
  adaptation?: number;
  /** S7-07a: log-average luminance of the displayed radiance `albedo · stored / π` over room-facing shell texels. */
  displayLogLuminance?: number;
  /** S7-07a: the white-balance gains baked into the texels (`whiteBalanceGains(illuminant, 0)`). */
  whiteBalance?: [number, number, number];
}

/**
 * S7-06 manifest: texels hold display irradiance `T(k · E) / headroom` (sRGB), so every bound material gets
 * `lightMapIntensity = encoding.headroom`; `displayExposure` (k) and `keyIrradiance` (lux) are recorded per time of day,
 * and (S7-07a) the adaptation, the displayed log-average luminance and the white balance the baked camera works from.
 */
export interface BakeManifestV2 {
  version: 2;
  encoding: { headroom: number; knee: number };
  /** `LIGHTMAP_UV_ALGO` of the unwrapper that made the bake; `charts` / `mesh` receivers bind only when it matches. */
  uvAlgo: number;
  day: BakeTimeOfDayV2;
  night: BakeTimeOfDayV2;
  shellCharts: LightmapChart[];
  itemCharts: LightmapChart[];
  samplesPerTexel: number;
  durationMs: number;
  nightHasLitFixtures: boolean;
}

export type BakeManifest = BakeManifestV1 | BakeManifestV2;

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
