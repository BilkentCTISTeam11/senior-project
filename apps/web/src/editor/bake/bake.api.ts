import { type BakeLightingFacts, canonicalBakePayload } from '@keyif/scene-engine';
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
   * S7-07a / S7-07c: the adaptation share (displayed key / `BAKE_DISPLAY_TARGET`): 1 by day; at night the night share
   * `nightShare(E_key)` (0.15..1.6), displayed by the camera (layout C: the night texels keep the day key); 0 when black.
   * Optional: the baked camera falls back to the legibility rig when it is missing.
   */
  adaptation?: number;
  /** S7-07a: log-average luminance of the displayed radiance `albedo · stored / π` over room-facing shell texels. */
  displayLogLuminance?: number;
  /** S7-07a: the white-balance gains baked into the texels (`whiteBalanceGains(illuminant, 0)`). */
  whiteBalance?: [number, number, number];
}

/**
 * S7-07b: the baked reflection probe. One record per manifest: the day block sits in the day shell atlas and the night block
 * in the night shell atlas, at the same place. Layout and orientation: `probeCodec.ts`.
 */
export interface BakeProbeRecord {
  /** Top-left pixel of the `3·face × 2·face` block in the shell atlas image (rows as stored, top row 0). */
  x: number;
  y: number;
  /** Face size P in pixels. */
  face: number;
  /** Capture point, world metres. */
  position: [number, number, number];
  /**
   * The projection box (world metres): centre, half-extents along its own axes, and `yaw`, the angle in radians of the
   * box's local +X axis in the world XZ plane measured as `atan2(z, x)` (local +X = (cos yaw, 0, sin yaw), local +Z =
   * (−sin yaw, 0, cos yaw), local +Y = world +Y).
   */
  box: { center: [number, number, number]; halfExtents: [number, number, number]; yaw: number };
  /** B5: per-channel log encoding of the display radiance. */
  encoding: { kind: 'log2'; c: number; hp: number };
  /**
   * S7-07b part 2 (§8 S4): floor polygon area / box footprint area, in (0, 1]. 1 for a rectangular room; lower values
   * (an L-shaped room) mean box-projected reflections are approximate. Informational; optional so older records stay valid.
   */
  fill?: number;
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
  /** Optional v2 diagnostics. Older bakes have no moon-only pass. */
  nightHasSky?: boolean;
  iesFallbacks?: number;
  estimatedBulbLayouts?: number;
  /** S7-07b: the reflection probe packed into both shell atlases; absent when it did not fit (the view falls back). */
  probe?: BakeProbeRecord;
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
  lightingFacts?: BakeLightingFacts,
): Promise<string> {
  return bakeSignatureOfPayload(canonicalBakePayload(room, scene, lightingFacts));
}

/** The 64-char SHA-256 `sceneSignature` of a `canonicalBakePayload` string (S7-07d: the payload is compared synchronously first). */
export async function bakeSignatureOfPayload(payload: string): Promise<string> {
  const bytes = new TextEncoder().encode(payload);
  const digest = await crypto.subtle.digest('SHA-256', bytes);
  return Array.from(new Uint8Array(digest))
    .map((b) => b.toString(16).padStart(2, '0'))
    .join('');
}
