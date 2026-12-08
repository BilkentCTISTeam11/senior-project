import {
  Box3,
  BufferAttribute,
  type BufferGeometry,
  Color,
  Matrix3,
  type Mesh,
  type MeshStandardMaterial,
  type Object3D,
  Vector3,
} from 'three';
import {
  generateBoxUv1,
  planItemsAtlas,
  planShellAtlas,
  renderLighting,
  type AtlasChartInput,
  type RenderLight,
} from '@keyif/scene-engine';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { type RenderCapability } from '../render/gpuCapability';
import { buildRenderScene } from '../render/buildRenderScene';
import { parseIesToTexture, type ParsedIesProfile } from '../render/iesTexture';
import { placedItemIdOf } from '../render/renderTags';
import { type BakeTracerApi, type OpenBakeTracerResult } from '../render/renderTracerTypes';
import { type EditorProduct } from '../editor.api';
import { fetchLightProfiles } from '../lightProfiles.api';
import { fixtureDimsOf } from '../three/fixtureLights';
import {
  encodeLightmapToWebp,
  rasterizeAtlasGBuffer,
  recoverAndEncodeLightmap,
  type RasterizeMeshInput,
} from './atlasRasterizer';
import {
  computeSceneBakeSignature,
  uploadDesignBake,
  type BakeManifest,
  type DesignBakeRecord,
} from './bake.api';
import { type BakeBlobs, type BakePhase } from './bake.store';
import { detectClientBakeCapability } from './startClientBake';

export const DEFAULT_BAKE_SPP = 32;
const DENOISE_TIMEOUT_MS = 60_000;

export interface BakeSessionDeps {
  openBakeTracer?: (opts: { width: number; height: number }) => Promise<OpenBakeTracerResult>;
  checkCapability?: () => Promise<RenderCapability>;
  fetchIesText?: (url: string) => Promise<string>;
  upload?: typeof uploadDesignBake;
  encodeWebp?: typeof encodeLightmapToWebp;
}

export interface RunBakeOptions {
  designId: string;
  designVersion: number;
  room: RoomDocument;
  scene: SceneDocument;
  products: Record<string, EditorProduct>;
  liveScene: Object3D;
  maxResolution: number;
  samplesPerTexel?: number;
  signal: AbortSignal;
  onProgress: (phase: BakePhase, progress: number) => void;
  deps?: BakeSessionDeps;
}

const abortErr = (): Error => Object.assign(new Error('aborted'), { name: 'AbortError' });

function isEmissiveGlowMesh(mesh: Mesh): boolean {
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  return mats.some((m) => {
    const std = m as MeshStandardMaterial | undefined;
    if (!std || typeof std.emissiveIntensity !== 'number' || std.emissiveIntensity <= 0.01) return false;
    return Boolean(std.emissive && (std.emissive.r + std.emissive.g + std.emissive.b > 0.01 || std.emissiveMap));
  });
}

function isTransmissiveMesh(mesh: Mesh): boolean {
  const mats = Array.isArray(mesh.material) ? mesh.material : [mesh.material];
  return mats.some((m) => {
    const phys = m as { transmission?: number; opacity?: number; transparent?: boolean } | undefined;
    return Boolean(phys && ((phys.transmission ?? 0) > 0.05 || (phys.transparent && (phys.opacity ?? 1) < 0.85)));
  });
}

function receiverAlbedoOf(mesh: Mesh): [number, number, number] {
  const mat = (Array.isArray(mesh.material) ? mesh.material[0] : mesh.material) as MeshStandardMaterial | undefined;
  if (!mat?.color) return [0.75, 0.75, 0.75];
  const c = new Color().copy(mat.color);
  return [c.r, c.g, c.b];
}

function collectWorldMeshData(mesh: Mesh, uv1: Float32Array): RasterizeMeshInput | null {
  const geom = mesh.geometry;
  const posAttr = geom.getAttribute('position');
  if (!posAttr || posAttr.count === 0) return null;
  if (!geom.getAttribute('normal')) geom.computeVertexNormals();
  const normAttr = geom.getAttribute('normal');

  mesh.updateWorldMatrix(true, false);
  const worldPositions = new Float32Array(posAttr.count * 3);
  const worldNormals = new Float32Array(posAttr.count * 3);
  const normalMatrix = new Matrix3().getNormalMatrix(mesh.matrixWorld);
  const v = new Vector3();

  for (let i = 0; i < posAttr.count; i++) {
    v.fromBufferAttribute(posAttr, i).applyMatrix4(mesh.matrixWorld);
    worldPositions[i * 3] = v.x;
    worldPositions[i * 3 + 1] = v.y;
    worldPositions[i * 3 + 2] = v.z;

    v.fromBufferAttribute(normAttr, i).applyMatrix3(normalMatrix).normalize();
    worldNormals[i * 3] = v.x;
    worldNormals[i * 3 + 1] = v.y;
    worldNormals[i * 3 + 2] = v.z;
  }

  return {
    worldPositions,
    worldNormals,
    uv1,
    indices: geom.index ? geom.index.array : null,
    albedoRgb: receiverAlbedoOf(mesh),
  };
}

function meshSurfaceExtents(mesh: Mesh): { widthM: number; heightM: number } {
  const box = new Box3().setFromObject(mesh);
  const size = new Vector3();
  box.getSize(size);
  const dims = [size.x, size.y, size.z].sort((a, b) => b - a);
  return { widthM: Math.max(0.1, dims[0]!), heightM: Math.max(0.1, dims[1]!) };
}

function collectBakeReceivers(bakeScene: Object3D): {
  shellMeshes: { key: string; mesh: Mesh }[];
  itemMeshes: { key: string; mesh: Mesh }[];
} {
  const shellMeshes: { key: string; mesh: Mesh }[] = [];
  const itemMeshes: { key: string; mesh: Mesh }[] = [];
  const itemMeshCounters = new Map<string, number>();
  let shellIdx = 0;

  bakeScene.traverse((obj) => {
    const mesh = obj as Mesh;
    if (!mesh.isMesh || !mesh.geometry) return;
    // B-2: exclude emissive Glow meshes (2000 nits) and transmissive glass from lightmap receiver atlases
    if (isEmissiveGlowMesh(mesh) || isTransmissiveMesh(mesh)) return;

    let itemId: string | undefined;
    let cur: Object3D | null = obj;
    while (cur && !itemId) {
      itemId = placedItemIdOf(cur);
      cur = cur.parent;
    }

    if (itemId) {
      const idx = itemMeshCounters.get(itemId) ?? 0;
      itemMeshCounters.set(itemId, idx + 1);
      itemMeshes.push({ key: `item:${itemId}:mesh:${idx}`, mesh });
    } else {
      const baseName = mesh.name ? mesh.name.replace(/[^a-zA-Z0-9:_-]/g, '_') : `shell`;
      shellMeshes.push({ key: `shell:${baseName}:${shellIdx++}`, mesh });
    }
  });

  return { shellMeshes, itemMeshes };
}

async function resolveIesMapsForLights(
  lights: readonly RenderLight[],
  fetchIesText: (url: string) => Promise<string>,
): Promise<Map<string, ParsedIesProfile>> {
  const out = new Map<string, ParsedIesProfile>();
  const catalogue = await fetchLightProfiles();
  const urlByProfileId = new Map(catalogue.profiles.map((p) => [p.id, p.iesUrl]));
  const textCache = new Map<string, string>();

  const seenIds = new Set<string>();
  for (const light of lights) {
    if (seenIds.has(light.id)) continue;
    seenIds.add(light.id);
    const url = light.customIesUrl ?? (light.profileId ? urlByProfileId.get(light.profileId) ?? null : null);
    if (!url) continue;
    try {
      let text = textCache.get(url);
      if (!text) {
        text = await fetchIesText(url);
        textCache.set(url, text);
      }
      // Compute yaw from light.axis for asymmetric 2D IES orientation (B-3)
      const yawDeg = (Math.atan2(light.axis[2], light.axis[0]) * 180) / Math.PI;
      out.set(light.id, parseIesToTexture(text, yawDeg));
    } catch {
      // Graceful fallback to analytic cone when IES fetch fails
    }
  }
  return out;
}

async function traceAndDenoiseAtlas(
  tracer: BakeTracerApi,
  targetSpp: number,
  validTexels: number,
  width: number,
  height: number,
  signal: AbortSignal,
  onBatch: (fraction: number) => void,
): Promise<Float32Array> {
  if (validTexels <= 0) {
    onBatch(1);
    return new Float32Array(width * height * 4);
  }
  // WebGPUPathTracer averages sampleCount across all width*height pixels including empty gutter pixels.
  // Scale target avg by fillRatio so sparse atlases converge at ~targetSpp per valid texel without oversampling.
  const fillRatio = Math.max(0.01, Math.min(1, validTexels / Math.max(1, width * height)));
  const effectiveTargetAvg = targetSpp * fillRatio;
  const maxBatches = Math.max(64, targetSpp * 4);

  let avg = 0;
  let batches = 0;
  while (avg < effectiveTargetAvg && batches < maxBatches) {
    if (signal.aborted) throw abortErr();
    await tracer.sample();
    batches++;
    const counts = await tracer.counts();
    avg = counts.avg;
    onBatch(Math.min(1, avg / effectiveTargetAvg));
  }
  if (signal.aborted) throw abortErr();
  try {
    return await tracer.denoise({ signal, timeoutMs: DENOISE_TIMEOUT_MS });
  } catch (err) {
    if ((err as Error)?.name === 'AbortError') throw err;
    // Fallback to raw HDR readback if OIDN weights are unavailable in test/offline environments
    return tracer.readHdr();
  }
}

/**
 * S7-03 (Işık-3) + S7-04 (Işık-4): Runs the full client-side WebGPU lightmap bake (Day + Night on a single BVH),
 * snapshots day+night rigs before tracing so mid-bake edits never corrupt the night pass,
 * encodes HDR-normalized sRGB WebP lightmaps, and uploads them to `POST /designs/:id/bakes`.
 */
export async function runClientBake(options: RunBakeOptions): Promise<{
  bake: DesignBakeRecord;
  nightDarkNotice: boolean;
  blobs: BakeBlobs;
}> {
  const {
    designId,
    designVersion,
    room,
    scene,
    products,
    liveScene,
    maxResolution,
    samplesPerTexel = DEFAULT_BAKE_SPP,
    signal,
    onProgress,
    deps = {},
  } = options;

  const t0 = performance.now();
  onProgress('preparing', 2);

  // Architect A3: capture the canonical start signature before any awaits or tracing.
  const startSignaturePromise = computeSceneBakeSignature(room, scene);

  const checkCap = deps.checkCapability ?? detectClientBakeCapability;
  const capability = await checkCap();
  if (!capability.ok) {
    throw new Error(capability.detail ?? `WebGPU bake unavailable: ${capability.reason}`);
  }
  if (signal.aborted) throw abortErr();

  const fixtures = fixtureDimsOf(products);
  const daySceneDoc: SceneDocument = {
    ...scene,
    lighting: {
      ...scene.lighting,
      exterior: {
        azimuth: scene.lighting.exterior?.azimuth ?? 140,
        elevation: scene.lighting.exterior?.elevation ?? 45,
        intensity: scene.lighting.exterior?.intensity ?? 1,
        ...(scene.lighting.exterior?.colorTemp ? { colorTemp: scene.lighting.exterior.colorTemp } : {}),
        mode: 'SUN',
      },
    },
  };
  const nightSceneDoc: SceneDocument = {
    ...scene,
    lighting: {
      ...scene.lighting,
      exterior: {
        azimuth: scene.lighting.exterior?.azimuth ?? 140,
        elevation: scene.lighting.exterior?.elevation ?? 45,
        intensity: 0.1,
        mode: 'MOON',
      },
    },
  };

  const dayLighting = renderLighting({ room, scene: daySceneDoc, fixtures });
  const nightLighting = renderLighting({ room, scene: nightSceneDoc, fixtures });

  const fetchText =
    deps.fetchIesText ??
    (async (url: string) => {
      const r = await fetch(url);
      if (!r.ok) throw new Error(`IES HTTP ${r.status}`);
      return r.text();
    });

  const iesByLightId = await resolveIesMapsForLights(
    [...dayLighting.lights, ...nightLighting.lights],
    fetchText,
  );
  if (signal.aborted) throw abortErr();

  const dummyCam = (liveScene.children.find((c) => (c as { isCamera?: boolean }).isCamera) ?? liveScene) as never;
  const dayBuilt = buildRenderScene(liveScene, {
    camera: dummyCam,
    room,
    lighting: dayLighting,
    bakeMode: true,
    iesByLightId,
  });
  if (!dayBuilt.ok) throw new Error(dayBuilt.message);

  // Include built-in LED emitters (e.g. cove/niche/panel LEDs) so LED-lit rooms bake night lighting too.
  const nightHasLitFixtures =
    nightLighting.lights.some((l) => l.lumens > 0) || dayBuilt.report.ledEmitters > 0;

  // Architect A3: build the night light rig from the same start snapshot BEFORE long day tracing starts,
  // so mid-bake edits to `liveScene` cannot corrupt the night pass.
  const nightBuilt = nightHasLitFixtures
    ? buildRenderScene(liveScene, {
        camera: dummyCam,
        room,
        lighting: nightLighting,
        bakeMode: true,
        iesByLightId,
      })
    : null;
  if (nightBuilt && !nightBuilt.ok) {
    dayBuilt.dispose();
    throw new Error(nightBuilt.message);
  }

  let tracer: BakeTracerApi | null = null;
  const clonedGeometries: BufferGeometry[] = [];
  const cloneNonIndexed = (mesh: Mesh): BufferGeometry => {
    // Never mutate shared live-scene BufferGeometry in place; un-index so per-face UV1 box tiles never smear.
    const geom = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
    mesh.geometry = geom;
    clonedGeometries.push(geom);
    return geom;
  };
  try {
    const { shellMeshes, itemMeshes } = collectBakeReceivers(dayBuilt.scene);

    const shellInputs: AtlasChartInput[] = shellMeshes.map(({ key, mesh }) => ({
      key,
      ...meshSurfaceExtents(mesh),
    }));
    const shellPlan = planShellAtlas(shellInputs, maxResolution);
    const shellChartByKey = new Map(shellPlan.charts.map((c) => [c.key, c]));

    const shellRasterInputs: RasterizeMeshInput[] = [];
    for (const { key, mesh } of shellMeshes) {
      const chart = shellChartByKey.get(key);
      if (!chart) continue;
      const geom = cloneNonIndexed(mesh);
      const posAttr = geom.getAttribute('position');
      if (!posAttr) continue;
      if (!geom.getAttribute('normal')) geom.computeVertexNormals();
      const normAttr = geom.getAttribute('normal');
      const uv1 = generateBoxUv1(posAttr.array, normAttr?.array, chart);
      geom.setAttribute('uv1', new BufferAttribute(uv1, 2));
      const data = collectWorldMeshData(mesh, uv1);
      if (data) shellRasterInputs.push(data);
    }

    const itemResCap = Math.min(1024, Math.max(256, Math.floor(maxResolution / 2)));
    const itemInputs: AtlasChartInput[] = itemMeshes.map(({ key, mesh }) => ({
      key,
      ...meshSurfaceExtents(mesh),
    }));
    const itemsPlan = itemInputs.length > 0 ? planItemsAtlas(itemInputs, itemResCap) : null;
    const itemChartByKey = new Map((itemsPlan?.charts ?? []).map((c) => [c.key, c]));

    const itemRasterInputs: RasterizeMeshInput[] = [];
    for (const { key, mesh } of itemMeshes) {
      const chart = itemChartByKey.get(key);
      if (!chart) continue;
      const geom = cloneNonIndexed(mesh);
      const posAttr = geom.getAttribute('position');
      if (!posAttr) continue;
      if (!geom.getAttribute('normal')) geom.computeVertexNormals();
      const normAttr = geom.getAttribute('normal');
      const uv1 = generateBoxUv1(posAttr.array, normAttr?.array, chart);
      geom.setAttribute('uv1', new BufferAttribute(uv1, 2));
      const data = collectWorldMeshData(mesh, uv1);
      if (data) itemRasterInputs.push(data);
    }

    onProgress('preparing', 8);
    const shellGBuf = await rasterizeAtlasGBuffer(shellRasterInputs, shellPlan.width, shellPlan.height, { signal });
    const itemsGBuf =
      itemsPlan && itemRasterInputs.length > 0
        ? await rasterizeAtlasGBuffer(itemRasterInputs, itemsPlan.width, itemsPlan.height, { signal })
        : null;

    const openBake =
      deps.openBakeTracer ??
      (async (o: { width: number; height: number }) => {
        const loader = (await import('../render/renderDefaults')).loadBakeTracer;
        const fn = await loader();
        return fn(o);
      });
    const opened = await openBake({ width: shellPlan.width, height: shellPlan.height });
    if (!opened.ok) throw new Error(opened.detail ?? `WebGPU bake init failed: ${opened.reason}`);
    tracer = opened.tracer;

    // 1. Build BVH ONCE with Day lights + shell atlas
    onProgress('baking-day', 12);
    tracer.build(dayBuilt.scene, shellGBuf);
    const dayShellHdr = await traceAndDenoiseAtlas(
      tracer,
      samplesPerTexel,
      shellGBuf.validTexels,
      shellGBuf.width,
      shellGBuf.height,
      signal,
      (f) => onProgress('baking-day', 12 + f * (itemsGBuf ? 25 : 38)),
    );
    const dayShellEncoded = recoverAndEncodeLightmap(
      dayShellHdr,
      shellGBuf.albedoData,
      shellGBuf.posData,
      shellGBuf.width,
      shellGBuf.height,
    );

    let dayItemsEncoded = null;
    if (itemsGBuf) {
      tracer.setAtlas(itemsGBuf);
      const dayItemsHdr = await traceAndDenoiseAtlas(
        tracer,
        Math.max(16, Math.round(samplesPerTexel / 2)),
        itemsGBuf.validTexels,
        itemsGBuf.width,
        itemsGBuf.height,
        signal,
        (f) => onProgress('baking-day', 37 + f * 13),
      );
      dayItemsEncoded = recoverAndEncodeLightmap(
        dayItemsHdr,
        itemsGBuf.albedoData,
        itemsGBuf.posData,
        itemsGBuf.width,
        itemsGBuf.height,
      );
    }

    // 2. Switch to Night lights on the SAME BVH (re-using buildRenderScene's night lights)
    onProgress('baking-night', 52);
    let nightShellEncoded;
    let nightItemsEncoded = null;

    if (!nightHasLitFixtures || !nightBuilt || !nightBuilt.ok) {
      // Valid black night lightmap (exposureScale = 1, no NaN) when all lamps are switched off
      nightShellEncoded = recoverAndEncodeLightmap(
        new Float32Array(shellGBuf.width * shellGBuf.height * 4),
        shellGBuf.albedoData,
        shellGBuf.posData,
        shellGBuf.width,
        shellGBuf.height,
      );
      if (itemsGBuf) {
        nightItemsEncoded = recoverAndEncodeLightmap(
          new Float32Array(itemsGBuf.width * itemsGBuf.height * 4),
          itemsGBuf.albedoData,
          itemsGBuf.posData,
          itemsGBuf.width,
          itemsGBuf.height,
        );
      }
      onProgress('baking-night', 88);
    } else {
      // Swap lights in dayBuilt.scene from the start-snapshot `nightBuilt` so BVH geometry stays intact
      const removeLights: Object3D[] = [];
      dayBuilt.scene.traverse((o) => {
        if ((o as { isLight?: boolean }).isLight || o.userData?.renderLight || o.userData?.renderDaylight) {
          removeLights.push(o);
        }
      });
      for (const l of removeLights) l.parent?.remove(l);

      const nightLights: Object3D[] = [];
      nightBuilt.scene.traverse((o) => {
        if ((o as { isLight?: boolean }).isLight || o.userData?.renderLight) nightLights.push(o);
      });
      for (const l of nightLights) dayBuilt.scene.add(l);
      dayBuilt.scene.background = nightBuilt.scene.background;
      dayBuilt.scene.backgroundIntensity = nightBuilt.scene.backgroundIntensity;

      tracer.setAtlas(shellGBuf);
      tracer.updateLights();
      const nightShellHdr = await traceAndDenoiseAtlas(
        tracer,
        samplesPerTexel,
        shellGBuf.validTexels,
        shellGBuf.width,
        shellGBuf.height,
        signal,
        (f) => onProgress('baking-night', 52 + f * (itemsGBuf ? 24 : 36)),
      );
      nightShellEncoded = recoverAndEncodeLightmap(
        nightShellHdr,
        shellGBuf.albedoData,
        shellGBuf.posData,
        shellGBuf.width,
        shellGBuf.height,
      );

      if (itemsGBuf) {
        tracer.setAtlas(itemsGBuf);
        const nightItemsHdr = await traceAndDenoiseAtlas(
          tracer,
          Math.max(16, Math.round(samplesPerTexel / 2)),
          itemsGBuf.validTexels,
          itemsGBuf.width,
          itemsGBuf.height,
          signal,
          (f) => onProgress('baking-night', 76 + f * 12),
        );
        nightItemsEncoded = recoverAndEncodeLightmap(
          nightItemsHdr,
          itemsGBuf.albedoData,
          itemsGBuf.posData,
          itemsGBuf.width,
          itemsGBuf.height,
        );
      }
    }

    if (signal.aborted) throw abortErr();
    onProgress('uploading', 90);

    const encode = deps.encodeWebp ?? encodeLightmapToWebp;
    const [dayShellBlob, nightShellBlob, dayItemsBlob, nightItemsBlob, sceneSignature] = await Promise.all([
      encode(dayShellEncoded),
      encode(nightShellEncoded),
      dayItemsEncoded ? encode(dayItemsEncoded) : Promise.resolve(null),
      nightItemsEncoded ? encode(nightItemsEncoded) : Promise.resolve(null),
      startSignaturePromise,
    ]);

    const manifest: BakeManifest = {
      version: 1,
      day: {
        shellExposure: dayShellEncoded.exposureScale,
        itemsExposure: dayItemsEncoded?.exposureScale ?? 1,
      },
      night: {
        shellExposure: nightShellEncoded.exposureScale,
        itemsExposure: nightItemsEncoded?.exposureScale ?? 1,
      },
      shellCharts: shellPlan.charts.map(({ key, u0, v0, u1, v1 }) => ({ key, u0, v0, u1, v1 })),
      itemCharts: (itemsPlan?.charts ?? []).map(({ key, u0, v0, u1, v1 }) => ({ key, u0, v0, u1, v1 })),
      samplesPerTexel,
      durationMs: Math.round(performance.now() - t0),
      nightHasLitFixtures,
    };

    const upload = deps.upload ?? uploadDesignBake;
    const bake = await upload({
      designId,
      designVersion,
      sceneSignature,
      resolution: shellPlan.width,
      itemResolution: itemsPlan && dayItemsBlob ? itemsPlan.width : 0,
      manifest,
      dayShell: dayShellBlob,
      nightShell: nightShellBlob,
      dayItems: dayItemsBlob,
      nightItems: nightItemsBlob,
    });

    onProgress('done', 100);
    return {
      bake,
      nightDarkNotice: !nightHasLitFixtures,
      blobs: {
        dayShell: dayShellBlob,
        nightShell: nightShellBlob,
        dayItems: dayItemsBlob,
        nightItems: nightItemsBlob,
      },
    };
  } finally {
    await tracer?.dispose();
    if (nightBuilt?.ok) nightBuilt.dispose();
    dayBuilt.dispose();
    for (const g of clonedGeometries) g.dispose();
    for (const ies of iesByLightId.values()) ies.texture.dispose();
  }
}
