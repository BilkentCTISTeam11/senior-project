import {
  BufferAttribute,
  type BufferGeometry,
  Color,
  Matrix3,
  type Mesh,
  type MeshStandardMaterial,
  type Object3D,
  PerspectiveCamera,
  Vector3,
} from 'three';
import {
  ITEMS_TEXELS_PER_METRE,
  openingEmission,
  LIGHTMAP_UV_ALGO,
  planLightmapAtlas,
  planLightmapAtlasWithProbe,
  planReflectionProbe,
  SHELL_ROOM_TEXELS_PER_METRE,
  type PackedAtlasChart,
  type ProbeBlockReservation,
  type ReflectionProbePlacement,
} from '@keyif/scene-engine';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { type RenderCapability } from '../render/gpuCapability';
import { whiteBalanceGains } from '../render/exposure';
import { buildRenderScene } from '../render/buildRenderScene';
import { bakeLightingSnapshot } from '../render/lightingInputs';
import { disposeIesMaps, resolveIesMapsForLights, type IesResolveDeps } from '../render/iesResolve';
import { type BakeTracerApi, type OpenBakeTracerResult } from '../render/renderTracerTypes';
import { type EditorProduct } from '../editor.api';
import {
  computeBakeExposure,
  displayLogLuminance,
  encodeLightmap,
  encodeLightmapToWebp,
  HIGHLIGHT_KNEE,
  LIGHTMAP_HEADROOM,
  NEUTRAL_WHITE_BALANCE,
  rasterizeAtlasGBuffer,
  recoverIrradiance,
  type AtlasGBuffer,
  type BakeExposure,
  type EncodedLightmap,
  type RasterizeMeshInput,
  type RecoveredIrradiance,
  type WhiteBalanceGains,
} from './atlasRasterizer';
import { planItemSeams, stitchItemSeams } from './itemSeams';
import {
  computeSceneBakeSignature,
  uploadDesignBake,
  type BakeManifestV2,
  type BakeProbeRecord,
  type BakeTimeOfDayV2,
  type DesignBakeRecord,
  type LightmapChart,
} from './bake.api';
import { type BakeBlobs, type BakePhase } from './bake.store';
import { collectBakeReceivers, type BakeLightmapClass, type BakeReceiverEntry } from './bakeReceivers';
import { projectReceiver, planReceiverChart, type PlannedReceiverChart, type ReceiverKind } from './receiverUv';
import { encodeProbeBlock, orientProbeFaceCamera, probeObstacleBoxes, writeProbeBlock } from './probeCapture';
import { DEFAULT_PROBE_ENCODING } from './probeCodec';
import { detectClientBakeCapability } from './startClientBake';
import { isLosslessWebpBlob, isWebpBlob, releaseWebpWorker } from './webpEncode';

export const DEFAULT_BAKE_SPP = 32;
const DENOISE_TIMEOUT_MS = 60_000;

export interface BakeSessionDeps {
  openBakeTracer?: (opts: { width: number; height: number }) => Promise<OpenBakeTracerResult>;
  checkCapability?: () => Promise<RenderCapability>;
  fetchIesText?: IesResolveDeps['fetchIesText'];
  fetchCatalogue?: IesResolveDeps['fetchCatalogue'];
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
  /** The caller owns the editor revision and current canvas. Tests can supply a static scene. */
  isCurrent?: () => boolean;
  /** A save of this exact scene may have completed during tracing. */
  currentVersion?: () => number;
  deps?: BakeSessionDeps;
}

const gpuError = (): Error => Object.assign(new Error('Bake tracing did not complete'), { code: 'BAKE_GPU_ERROR' });
const abortErr = (): Error => Object.assign(new Error('aborted'), { name: 'AbortError' });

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

interface PreparedReceiver {
  key: string;
  mesh: Mesh;
  geom: BufferGeometry;
  planned: PlannedReceiverChart;
  lightmapClass: BakeLightmapClass;
}

interface PlacedReceiver {
  packed: PackedAtlasChart;
  receiver: PreparedReceiver;
}

/** Chart rectangles are stored to 1e-6 (≈ 0.001 px at 1024) to keep the manifest small; uv1 is computed from the stored value. */
const round6 = (v: number): number => Math.round(v * 1e6) / 1e6;

/**
 * S7-06b/c: turns packed rectangles into manifest charts (rectangle + uv mode + pixel size + vertex count), writes each
 * receiver's `uv1` through `projectReceiver` (shared with the binder) and collects the rasterizer inputs.
 */
function bindCharts(
  prepared: readonly PreparedReceiver[],
  packedCharts: readonly PackedAtlasChart[],
): { charts: LightmapChart[]; rasterInputs: RasterizeMeshInput[]; seamInputs: RasterizeMeshInput[]; placed: PlacedReceiver[] } {
  const byKey = new Map(packedCharts.map((c) => [c.key, c]));
  const charts: LightmapChart[] = [];
  const rasterInputs: RasterizeMeshInput[] = [];
  const seamInputs: RasterizeMeshInput[] = [];
  const placed: PlacedReceiver[] = [];
  for (const receiver of prepared) {
    const packed = byKey.get(receiver.key);
    if (!packed) continue;
    const { uv } = receiver.planned;
    const chart: LightmapChart = {
      key: receiver.key,
      u0: round6(packed.u0),
      v0: round6(packed.v0),
      u1: round6(packed.u1),
      v1: round6(packed.v1),
      uv: uv.uv,
      ...(uv.uv === 'planar' ? { axisU: uv.axisU, axisV: uv.axisV } : {}),
      pw: packed.pw,
      ph: packed.ph,
      vc: receiver.planned.vc,
    };
    const projection = projectReceiver(receiver.geom, chart);
    if (!projection) continue;
    const { uv1, stitchable } = projection;
    receiver.geom.setAttribute('uv1', new BufferAttribute(uv1, 2));
    const data = collectWorldMeshData(receiver.mesh, uv1);
    if (!data) continue;
    charts.push(chart);
    rasterInputs.push(data);
    if (stitchable) seamInputs.push(data);
    placed.push({ packed, receiver });
  }
  return { charts, rasterInputs, seamInputs, placed };
}

/**
 * S7-06a (architect S6): exposure weight per texel = the chart's world area / its valid texels (exact for planar, box
 * and unwrapped charts alike), room-facing shell charts only. Undefined when no room-facing texel exists (every valid
 * texel then counts equally).
 */
function exposureWeights(gbuf: AtlasGBuffer, placed: readonly PlacedReceiver[]): Float32Array | undefined {
  const weights = new Float32Array(gbuf.width * gbuf.height);
  let any = false;
  for (const { packed, receiver } of placed) {
    if (receiver.lightmapClass !== 'room' || !(receiver.planned.worldArea > 0)) continue;
    const x1 = Math.min(gbuf.width, packed.px + packed.pw);
    const y1 = Math.min(gbuf.height, packed.py + packed.ph);
    let n = 0;
    for (let y = packed.py; y < y1; y++) {
      for (let x = packed.px; x < x1; x++) if (gbuf.posData[(y * gbuf.width + x) * 4 + 3] === 1) n++;
    }
    if (n === 0) continue;
    const w = receiver.planned.worldArea / n;
    for (let y = packed.py; y < y1; y++) {
      for (let x = packed.px; x < x1; x++) {
        const i = y * gbuf.width + x;
        if (gbuf.posData[i * 4 + 3] === 1) weights[i] = w;
      }
    }
    any = true;
  }
  return any ? weights : undefined;
}

/** S7-07a: one time of day of the manifest: k, the key, the adaptation, the displayed log-average and the baked gains. */
function timeOfDayRecord(exposure: BakeExposure, logLuminance: number, gains: WhiteBalanceGains): BakeTimeOfDayV2 {
  return {
    displayExposure: exposure.k,
    keyIrradiance: exposure.keyIrradiance,
    adaptation: exposure.adaptation,
    displayLogLuminance: logLuminance,
    whiteBalance: [gains[0], gains[1], gains[2]],
  };
}

/** Thrown before tracing when the browser cannot write WebP lightmaps (the API accepts WebP only). */
export const BAKE_WEBP_UNSUPPORTED = 'BAKE_WEBP_UNSUPPORTED';

async function assertWebpEncoder(encode: typeof encodeLightmapToWebp): Promise<void> {
  // Opaque grey, like a real lightmap (alpha 255).
  const px = new Uint8ClampedArray(4 * 4 * 4).fill(128);
  for (let i = 3; i < px.length; i += 4) px[i] = 255;
  const probe: EncodedLightmap = { srgbRgba: px, width: 4, height: 4 };
  // S7-06f: `encodeLightmapToWebp` already falls back to the WASM worker; this fails only when neither path works.
  let blob: Blob | null = null;
  let cause: unknown;
  try {
    blob = await encode(probe);
  } catch (err) {
    cause = err;
  }
  if (!blob || !(await isWebpBlob(blob))) {
    throw Object.assign(new Error('This browser cannot encode WebP lightmaps.', { cause }), { code: BAKE_WEBP_UNSUPPORTED });
  }
}

/** The API refuses files above 4 MB: a lossless map that large (2048 plans, noisy scenes) is re-encoded lossy at 0.95. */
export const LOSSLESS_UPLOAD_LIMIT_BYTES = 3.8 * 1024 * 1024;

async function encodeWithinUploadCap(encode: typeof encodeLightmapToWebp, encoded: EncodedLightmap): Promise<Blob> {
  const blob = await encode(encoded);
  return blob.size > LOSSLESS_UPLOAD_LIMIT_BYTES ? encode(encoded, 0.95) : blob;
}

/**
 * S7-07b review (finding 1): a shell atlas for upload. Lossless first. Over the cap with a probe block in it, the block is
 * cleared (`clearProbe` puts back the bytes the no-probe encode had there) and the atlas is encoded losslessly again, so
 * the noisy probe data never forces the whole lightmap lossy; only if that still overflows does it go lossy at 0.95.
 * `probeCleared` tells the caller to drop the probe record.
 */
export async function encodeShellForUpload(
  encode: typeof encodeLightmapToWebp,
  encoded: EncodedLightmap,
  clearProbe: (() => void) | null,
): Promise<{ blob: Blob; probeCleared: boolean }> {
  const blob = await encode(encoded);
  if (blob.size <= LOSSLESS_UPLOAD_LIMIT_BYTES) return { blob, probeCleared: false };
  if (clearProbe) {
    clearProbe();
    const cleared = await encode(encoded);
    if (cleared.size <= LOSSLESS_UPLOAD_LIMIT_BYTES) return { blob: cleared, probeCleared: true };
  }
  return { blob: await encode(encoded, 0.95), probeCleared: clearProbe !== null };
}

/**
 * S7-07b review (finding 4): the denoise budget of one probe face, scaled by P²: 2 s + 8 s at P = 128 (10 s), 4 s at 64.
 * The atlas keeps `DENOISE_TIMEOUT_MS`; a stalled denoiser therefore costs at most one short wait (the first failure
 * ends the probe).
 */
export function probeDenoiseTimeoutMs(face: number): number {
  return Math.round(2000 + (8000 * face * face) / (128 * 128));
}

/**
 * S7-07b (§8 B3): the probe's six cube-face views for the current lights, each traced to `targetSpp` and denoised. There
 * is no raw-readback fallback (review finding 2): a probe face that does not denoise ends the probe. Face f's camera
 * follows `orientProbeFaceCamera`. Returns the six readbacks (P × P RGBA32F, rows top down) or null when the tracer has no
 * view entry point. The caller restores the atlas (`setAtlas`) before any later atlas pass.
 */
async function captureProbeFaces(
  tracer: BakeTracerApi,
  position: readonly [number, number, number],
  face: number,
  targetSpp: number,
  signal: AbortSignal,
  onFraction: (fraction: number) => void,
): Promise<Float32Array[] | null> {
  if (typeof tracer.setView !== 'function') return null;
  const camera = new PerspectiveCamera(90, 1, 0.01, 100);
  const faces: Float32Array[] = [];
  for (let f = 0; f < 6; f++) {
    if (signal.aborted) throw abortErr();
    orientProbeFaceCamera(camera, f, position);
    tracer.setView(camera, face, face);
    const hdr = await traceAndDenoiseAtlas(tracer, targetSpp, face * face, face, face, signal, (fr) => onFraction((f + fr) / 6), {
      timeoutMs: probeDenoiseTimeoutMs(face),
      rawFallback: false,
    });
    if (hdr.length < face * face * 4) throw new Error(`probe face ${f}: readback of ${hdr.length} floats`);
    faces.push(hdr);
  }
  return faces;
}

interface ProbePassInput {
  tracer: BakeTracerApi;
  position: readonly [number, number, number];
  face: number;
  targetSpp: number;
  signal: AbortSignal;
  onFraction: (fraction: number) => void;
  /** GPU faults the tracer has reported so far (`onFault`). */
  faultCount: () => number;
  /** Encodes the faces and writes the block into the shell (inside the guard, review finding 5). */
  write: (faces: Float32Array[]) => void;
}

/**
 * The probe pass of one time of day. Any failure but a cancel means "no probe" (§8: never fail the bake for it): no view
 * entry point, a trace or denoise error or timeout, a GPU fault raised during the pass (review finding 2), or an encode /
 * write error (finding 5). True when the block was written.
 */
async function runProbePass(input: ProbePassInput): Promise<boolean> {
  const faultsBefore = input.faultCount();
  try {
    const faces = await captureProbeFaces(input.tracer, input.position, input.face, input.targetSpp, input.signal, input.onFraction);
    if (!faces) return false;
    if (input.faultCount() > faultsBefore) throw new Error('a GPU fault was raised during the probe pass');
    input.write(faces);
    return true;
  } catch (err) {
    if ((err as Error)?.name === 'AbortError' || input.signal.aborted) throw abortErr();
    // Text, not the error: the console keeps what it is given, and an error's stack keeps the path tracer.
    console.warn('[bake] reflection probe capture failed; baking without a probe', (err as Error)?.stack ?? String(err));
    return false;
  }
}

async function traceAndDenoiseAtlas(
  tracer: BakeTracerApi,
  targetSpp: number,
  validTexels: number,
  width: number,
  height: number,
  signal: AbortSignal,
  onBatch: (fraction: number) => void,
  options: { timeoutMs?: number; rawFallback?: boolean } = {},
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
    if (!Number.isFinite(avg) || avg < 0) throw gpuError();
    onBatch(Math.min(1, avg / effectiveTargetAvg));
  }
  if (signal.aborted) throw abortErr();
  if (avg < effectiveTargetAvg) throw gpuError();
  try {
    return await tracer.denoise({ signal, timeoutMs: options.timeoutMs ?? DENOISE_TIMEOUT_MS });
  } catch (err) {
    if ((err as Error)?.name === 'AbortError' || options.rawFallback === false) throw err;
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
    onProgress: publish,
    deps = {},
  } = options;

  const t0 = performance.now();
  let atlasFault = false;
  let inProbe = false;

  // Architect A3: capture the canonical start signature before any awaits or tracing.
  const ensureCurrent = () => {
    if (signal.aborted) throw abortErr();
    if (atlasFault) throw gpuError();
    if (options.isCurrent && !options.isCurrent()) throw Object.assign(new Error('Scene changed'), { code: 'BAKE_SCENE_CHANGED' });
  };
  const onProgress = (phase: BakePhase, progress: number) => {
    ensureCurrent();
    publish(phase, progress);
  };
  onProgress('preparing', 2);
  const { day: dayLighting, at, designed, webFacts, lightingFacts } = bakeLightingSnapshot(room, scene, products);
  const nightLighting = at('night');
  const startSignature = await computeSceneBakeSignature(room, scene, lightingFacts);

  const checkCap = deps.checkCapability ?? detectClientBakeCapability;
  const capability = await checkCap();
  if (!capability.ok) {
    throw new Error(capability.detail ?? `WebGPU bake unavailable: ${capability.reason}`);
  }
  if (signal.aborted) throw abortErr();

  // S7-06a (architect S5): the upload accepts WebP only. Checked right after the capability check, before any scene is
  // built, so a browser that cannot produce WebP fails at once, not after minutes of tracing.
  const encode = deps.encodeWebp ?? encodeLightmapToWebp;
  const cleanups: (() => void)[] = [releaseWebpWorker];
  let tracer: BakeTracerApi | null = null;
  const clonedGeometries: BufferGeometry[] = [];
  try {
    await assertWebpEncoder(encode);
    ensureCurrent();
    const iesByLightId = await resolveIesMapsForLights(dayLighting.lights, {
      fetchIesText: deps.fetchIesText, fetchCatalogue: deps.fetchCatalogue, timeoutMs: 15_000, signal,
    });
    cleanups.push(() => disposeIesMaps(iesByLightId));
    ensureCurrent();

    const dummyCam = (liveScene.children.find((c) => (c as { isCamera?: boolean }).isCamera) ?? liveScene) as never;
    const dayBuilt = buildRenderScene(liveScene, {
      camera: dummyCam,
      room: designed,
      webFacts,
      lighting: dayLighting,
      bakeMode: true,
      iesByLightId,
    });
    if (!dayBuilt.ok) throw new Error(dayBuilt.message);
    cleanups.push(dayBuilt.dispose);
    if (dayBuilt.report.unsupported.some((u) => u.kind === 'failed-fixture')) {
      throw Object.assign(new Error('Fixture model could not be loaded'), { code: 'BAKE_MODEL_FAILED' });
    }
    if (dayBuilt.report.unsupported.some((u) => u.kind === 'loading-placeholder')) {
      throw Object.assign(new Error('Model still loading'), { code: 'BAKE_MODEL_LOADING' });
    }

    // Include built-in LED emitters (e.g. cove/niche/panel LEDs) so LED-lit rooms bake night lighting too.
    const nightHasLitFixtures =
      nightLighting.lights.some((l) => l.lumens > 0) || dayBuilt.report.ledEmitters > 0;
    const nightHasSky = nightLighting.daylight.on && nightLighting.daylight.openings.some((o) =>
      openingEmission(nightLighting.daylight, o).nits > 0);
    const traceNight = nightHasLitFixtures || nightHasSky;

    // Architect A3: build the night light rig from the same start snapshot BEFORE long day tracing starts,
    // so mid-bake edits to `liveScene` cannot corrupt the night pass.
    const nightBuilt = traceNight
      ? buildRenderScene(liveScene, {
          camera: dummyCam,
          room: designed,
          webFacts,
          lighting: nightLighting,
          bakeMode: true,
          iesByLightId,
        })
      : null;
    if (nightBuilt && !nightBuilt.ok) throw new Error(nightBuilt.message);
    if (nightBuilt) cleanups.push(nightBuilt.dispose);
    const cloneNonIndexed = (mesh: Mesh): BufferGeometry => {
      // Never mutate shared live-scene BufferGeometry in place; un-index so per-face UV1 charts never smear.
      const geom = mesh.geometry.index ? mesh.geometry.toNonIndexed() : mesh.geometry.clone();
      mesh.geometry = geom;
      clonedGeometries.push(geom);
      return geom;
    };
    const { shellMeshes, itemMeshes } = collectBakeReceivers(dayBuilt.scene);

    // S7-06b/c: one chart per receiver, planned and UV-mapped by the same functions the walkthrough binder uses.
    const prepare = (entries: readonly BakeReceiverEntry[], kind: ReceiverKind): PreparedReceiver[] =>
      entries.flatMap(({ key, mesh, lightmapClass }) => {
        const authoredUv = mesh.userData?.lightmapUv === true && Boolean(mesh.geometry.getAttribute('uv1'));
        const geom = cloneNonIndexed(mesh);
        mesh.updateWorldMatrix(true, false);
        const planned = planReceiverChart(key, kind, lightmapClass, geom, mesh.matrixWorld, authoredUv);
        return planned ? [{ key, mesh, geom, planned, lightmapClass }] : [];
      });
    const shellPrepared = prepare(shellMeshes, 'shell');
    const itemPrepared = prepare(itemMeshes, 'item');

    // S7-07b (§8 S4, B4): the probe's position and box, then a shell plan with its block reserved (at most 5 % of the
    // no-probe density; 128, then 64, then none; the atlas never grows for it).
    const probePlacement: ReflectionProbePlacement | null = planReflectionProbe({
      floorPolygon: room.floorPolygon,
      ceilingHeight: room.ceilingHeight,
      obstacles: probeObstacleBoxes(dayBuilt.scene),
    });
    const shellPlanned = planLightmapAtlasWithProbe(
      shellPrepared.map((r) => r.planned.input),
      { maxResolution, targetTexelsPerMetre: SHELL_ROOM_TEXELS_PER_METRE, ...(probePlacement ? {} : { faceSizes: [] }) },
    );
    const shellPlan = shellPlanned.plan;
    const probeBlock: ProbeBlockReservation | null = probePlacement ? shellPlanned.probe : null;
    // S7-06c: items are capped by the plan alone (at most 1024), not by half of it; the API accepts the same.
    const itemResCap = Math.min(1024, Math.max(256, maxResolution));
    const itemsPlan =
      itemPrepared.length > 0
        ? planLightmapAtlas(
            itemPrepared.map((r) => r.planned.input),
            { maxResolution: itemResCap, targetTexelsPerMetre: ITEMS_TEXELS_PER_METRE },
          )
        : null;

    const shellBound = bindCharts(shellPrepared, shellPlan.charts);
    const itemBound = itemsPlan ? bindCharts(itemPrepared, itemsPlan.charts) : null;

    onProgress('preparing', 8);
    const shellGBuf = await rasterizeAtlasGBuffer(shellBound.rasterInputs, shellPlan.width, shellPlan.height, { signal, padForDenoise: true });
    const itemsGBuf =
      itemsPlan && itemBound && itemBound.rasterInputs.length > 0
        ? await rasterizeAtlasGBuffer(itemBound.rasterInputs, itemsPlan.width, itemsPlan.height, { signal, padForDenoise: true })
        : null;
    // S7-06a: the exposure key is the room-facing shell, each texel weighted by its chart's world area per texel.
    const shellWeights = exposureWeights(shellGBuf, shellBound.placed);
    const itemSeams = itemBound && itemsGBuf
      ? planItemSeams(itemBound.seamInputs, itemsGBuf.width, itemsGBuf.height)
      : null;
    const encodeItems = (recovered: RecoveredIrradiance, k: number, gains: WhiteBalanceGains) => {
      const encoded = encodeLightmap(recovered, k, gains);
      if (itemSeams) stitchItemSeams(itemSeams, encoded, recovered.valid);
      return encoded;
    };

    const openBake =
      deps.openBakeTracer ??
      (async (o: { width: number; height: number }) => {
        const loader = (await import('../render/renderDefaults')).loadBakeTracer;
        const fn = await loader();
        return fn(o);
      });
    ensureCurrent();
    const opened = await openBake({ width: shellPlan.width, height: shellPlan.height });
    if (!opened.ok) throw new Error(opened.detail ?? `WebGPU bake init failed: ${opened.reason}`);
    tracer = opened.tracer;
    // S7-07b review (finding 2): GPU faults are counted so a fault raised during the probe pass drops the probe.
    let faultCount = 0;
    tracer.onFault((fault) => {
      faultCount++;
      // A failed optional probe can be dropped. A lost device or invalid atlas must never be uploaded.
      if (!inProbe || fault.kind === 'DEVICE_LOST') atlasFault = true;
    });

    const recover = (hdr: Float32Array, gbuf: AtlasGBuffer) =>
      recoverIrradiance(hdr, gbuf.albedoData, gbuf.posData, gbuf.width, gbuf.height);
    const black = (gbuf: AtlasGBuffer): RecoveredIrradiance => ({
      irr: new Float32Array(gbuf.width * gbuf.height * 3),
      valid: new Uint8Array(gbuf.width * gbuf.height),
      width: gbuf.width,
      height: gbuf.height,
    });

    // 1. Build BVH ONCE with Day lights + shell atlas
    onProgress('baking-day', 12);
    tracer.build(dayBuilt.scene, shellGBuf);
    const dayShellRec = recover(
      await traceAndDenoiseAtlas(
        tracer,
        samplesPerTexel,
        shellGBuf.traceTexels,
        shellGBuf.width,
        shellGBuf.height,
        signal,
        (f) => onProgress('baking-day', 12 + f * (itemsGBuf ? 25 : 38)),
      ),
      shellGBuf,
    );
    // One k per time of day, shared by the shell and the items (furniture exposed with the walls).
    const dayExposure = computeBakeExposure(dayShellRec, 'day', shellWeights);
    // S7-07a §6 (owner 3d): Render's default white balance is baked into the texels, from the day scene's white point.
    const dayGains = whiteBalanceGains(dayBuilt.report.illuminantRgb, 0);
    const dayShellEncoded = encodeLightmap(dayShellRec, dayExposure.k, dayGains);
    const dayLogLuminance = displayLogLuminance(dayShellRec, shellGBuf.albedoData, dayExposure.k, dayGains, shellWeights);

    let dayItemsEncoded: EncodedLightmap | null = null;
    if (itemsGBuf) {
      tracer.setAtlas(itemsGBuf);
      const dayItemsHdr = await traceAndDenoiseAtlas(
        tracer,
        Math.max(16, Math.round(samplesPerTexel / 2)),
        itemsGBuf.traceTexels,
        itemsGBuf.width,
        itemsGBuf.height,
        signal,
        (f) => onProgress('baking-day', 37 + f * 13),
      );
      dayItemsEncoded = encodeItems(recover(dayItemsHdr, itemsGBuf), dayExposure.k, dayGains);
    }

    // S7-07b (§8 B3): the day probe runs last in the day, after every day atlas pass; the night pass below starts with
    // `setAtlas(shellGBuf)`, which restores the atlas camera and size. `restoreDay` / `restoreNight` put back the bytes the
    // no-probe encode had under each block (used when the probe is dropped later).
    let probeOk = Boolean(probePlacement && probeBlock);
    const restoreBlock: { day?: () => void; night?: () => void } = {};
    const bakeTracer = tracer;
    const probePass = async (mode: 'day' | 'night', encodedShell: EncodedLightmap, k: number, gains: WhiteBalanceGains, progress: (f: number) => void) => {
      ensureCurrent();
      inProbe = true;
      try {
        return await runProbePass({
          tracer: bakeTracer,
          position: probePlacement!.position,
          face: probeBlock!.face,
          targetSpp: samplesPerTexel,
          signal,
          onFraction: progress,
          faultCount: () => faultCount,
          write: (faces) => {
            const block = encodeProbeBlock(faces, probeBlock!.face, k, gains);
            const previous = writeProbeBlock(encodedShell, block, probeBlock!.x, probeBlock!.y, probeBlock!.face);
            restoreBlock[mode] = () => {
              writeProbeBlock(encodedShell, previous, probeBlock!.x, probeBlock!.y, probeBlock!.face);
            };
          },
        });
      } finally {
        inProbe = false;
      }
    };
    if (probeOk) probeOk = await probePass('day', dayShellEncoded, dayExposure.k, dayGains, (f) => onProgress('baking-day', 50 + f * 2));

    // 2. Switch to Night lights on the SAME BVH (re-using buildRenderScene's night lights)
    onProgress('baking-night', 52);
    let nightShellEncoded: EncodedLightmap;
    let nightItemsEncoded: EncodedLightmap | null = null;
    let nightExposure: BakeExposure = { k: 1, keyIrradiance: 0, adaptation: 0 };
    let nightGains: WhiteBalanceGains = NEUTRAL_WHITE_BALANCE;
    let nightLogLuminance = 0;

    if (!traceNight || !nightBuilt || !nightBuilt.ok) {
      // Valid black night lightmap (no NaN) when all lamps are switched off
      nightShellEncoded = encodeLightmap(black(shellGBuf), 1);
      if (itemsGBuf) nightItemsEncoded = encodeLightmap(black(itemsGBuf), 1);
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
      const nightShellRec = recover(
        await traceAndDenoiseAtlas(
          tracer,
          samplesPerTexel,
          shellGBuf.traceTexels,
          shellGBuf.width,
          shellGBuf.height,
          signal,
          (f) => onProgress('baking-night', 52 + f * (itemsGBuf ? 24 : 36)),
        ),
        shellGBuf,
      );
      nightExposure = computeBakeExposure(nightShellRec, 'night', shellWeights, !nightHasLitFixtures);
      // LED-only nights report a neutral white point, as in Render (S7-07a §9 item 12).
      nightGains = whiteBalanceGains(nightBuilt.report.illuminantRgb, 0);
      nightShellEncoded = encodeLightmap(nightShellRec, nightExposure.k, nightGains);
      nightLogLuminance = displayLogLuminance(nightShellRec, shellGBuf.albedoData, nightExposure.k, nightGains, shellWeights);

      if (itemsGBuf) {
        tracer.setAtlas(itemsGBuf);
        const nightItemsHdr = await traceAndDenoiseAtlas(
          tracer,
          Math.max(16, Math.round(samplesPerTexel / 2)),
          itemsGBuf.traceTexels,
          itemsGBuf.width,
          itemsGBuf.height,
          signal,
          (f) => onProgress('baking-night', 76 + f * 12),
        );
        nightItemsEncoded = encodeItems(recover(nightItemsHdr, itemsGBuf), nightExposure.k, nightGains);
      }

      // S7-07b: the night probe, last in the night (nothing traces after it). A night without any light has no pass:
      // the live view reuses the day cube at intensity 0 and never reads the night block.
      if (probeOk) probeOk = await probePass('night', nightShellEncoded, nightExposure.k, nightGains, (f) => onProgress('baking-night', 88 + f * 2));
    }

    if (signal.aborted) throw abortErr();
    onProgress('uploading', 90);

    // A probe dropped after its day block was written (night failure) leaves no stray bytes in the shells.
    if (!probeOk) {
      restoreBlock.day?.();
      restoreBlock.night?.();
    }
    const encodeForUpload = (e: EncodedLightmap) => encodeWithinUploadCap(encode, e);
    const shellForUpload = async (e: EncodedLightmap, clear: (() => void) | null): Promise<Blob> => {
      const { blob, probeCleared } = await encodeShellForUpload(encode, e, probeOk ? clear : null);
      if (probeCleared) probeOk = false;
      return blob;
    };
    const [dayShellBlob, nightShellBlob, dayItemsBlob, nightItemsBlob, sceneSignature] = await Promise.all([
      shellForUpload(dayShellEncoded, restoreBlock.day ?? null),
      shellForUpload(nightShellEncoded, restoreBlock.night ?? null),
      dayItemsEncoded ? encodeForUpload(dayItemsEncoded) : Promise.resolve(null),
      nightItemsEncoded ? encodeForUpload(nightItemsEncoded) : Promise.resolve(null),
      startSignature,
    ]);

    // S7-07b: the probe block is read back byte-exact, so a shell holding it must be lossless WebP (`VP8L`); an encoder that
    // ignored quality 1, or a lossy re-encode, drops the probe, never the bake.
    // The night block exists only when the night was traced (fixtures or moonlight); a dark night's shell is never read for it.
    if (probeOk && !(await isLosslessWebpBlob(dayShellBlob))) probeOk = false;
    if (probeOk && traceNight && !(await isLosslessWebpBlob(nightShellBlob))) probeOk = false;
    const probeRecord: BakeProbeRecord | null =
      probeOk && probePlacement && probeBlock
        ? {
            x: probeBlock.x,
            y: probeBlock.y,
            face: probeBlock.face,
            position: [...probePlacement.position],
            box: {
              center: [...probePlacement.box.center],
              halfExtents: [...probePlacement.box.halfExtents],
              yaw: probePlacement.box.yaw,
            },
            encoding: { ...DEFAULT_PROBE_ENCODING },
            fill: Math.round(probePlacement.fill * 1e4) / 1e4,
          }
        : null;

    const manifest: BakeManifestV2 = {
      version: 2,
      uvAlgo: LIGHTMAP_UV_ALGO,
      encoding: { headroom: LIGHTMAP_HEADROOM, knee: HIGHLIGHT_KNEE },
      day: timeOfDayRecord(dayExposure, dayLogLuminance, dayGains),
      night: timeOfDayRecord(nightExposure, nightLogLuminance, nightGains),
      shellCharts: shellBound.charts,
      itemCharts: itemsGBuf && itemBound ? itemBound.charts : [],
      samplesPerTexel,
      durationMs: Math.round(performance.now() - t0),
      nightHasLitFixtures,
      ...(nightHasSky ? { nightHasSky } : {}),
      ...(dayBuilt.report.iesFallbacks ? { iesFallbacks: dayBuilt.report.iesFallbacks } : {}),
      ...(dayBuilt.report.estimatedBulbLayouts ? { estimatedBulbLayouts: dayBuilt.report.estimatedBulbLayouts } : {}),
      ...(probeRecord ? { probe: probeRecord } : {}),
    };

    ensureCurrent();
    const upload = deps.upload ?? uploadDesignBake;
    const bake = await upload({
      designId,
      designVersion: options.currentVersion?.() ?? designVersion,
      sceneSignature,
      resolution: shellPlan.width,
      itemResolution: itemsPlan && itemsGBuf && dayItemsBlob ? itemsPlan.width : 0,
      manifest,
      dayShell: dayShellBlob,
      nightShell: nightShellBlob,
      dayItems: dayItemsBlob,
      nightItems: nightItemsBlob,
    });

    ensureCurrent();
    onProgress('done', 100);
    return {
      bake,
      nightDarkNotice: !traceNight,
      blobs: {
        dayShell: dayShellBlob,
        nightShell: nightShellBlob,
        dayItems: dayItemsBlob,
        nightItems: nightItemsBlob,
      },
    };
  } finally {
    try {
      await tracer?.dispose();
    } finally {
      for (const g of clonedGeometries) g.dispose();
      for (const cleanup of cleanups.reverse()) cleanup();
    }
  }
}
