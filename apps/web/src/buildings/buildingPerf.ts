/**
 * P3-8a Rev 3 slice R3-9: the pure half of the dev-only building perf page (`BuildingPerfPage`): the query, the synthetic profile as an API body,
 * the hard proxies of R3.7, the automatic orbit, the fps sampler and the line the owner pastes into the table of `P3-gates.md`.
 * Nothing here touches the network, a store or the DOM (the camera and clipboard live in `buildingPerfDom.ts`).
 */
import { Mesh, MeshBasicMaterial, Raycaster, Vector3, type BufferGeometry } from 'three';
import { buildingMassing, buildingMeshes, syntheticBuilding, unitAtFace, type SyntheticBuildingOptions } from '@keyif/scene-engine';
import { disposeLevelGeometries, levelGeometries } from './buildingGeometry';
import { massingBounds, massingToEngine, massingPrismCount } from './buildingScene';
import { bodyOfSynthetic } from './buildingView3dKit';
import type { BuildingLevel, MassingBody } from './buildings.api';

/** The measured window of R3.7: 60 s of continuous orbit and zoom. */
export const ORBIT_SECONDS = 60;
/** One turn in 30 s (two in the window) and one zoom breath in 20 s (three in the window). */
export const ORBIT_PERIOD_SEC = 30;
export const ZOOM_PERIOD_SEC = 20;
/** The distance moves between 0.7x and 1.3x of its start, inside the view's `minDistance` (0.1 r) and `maxDistance` (6 r) for the view's first frame. */
export const ZOOM_AMPLITUDE = 0.3;
/** The view's own draws on top of the merged level meshes: the ground and the compass (the page passes a north angle, so the compass is drawn). */
export const VIEW_EXTRA_DRAWS = 2;

/** The hard proxies of R3.7. Build and pick are limits for the CI machine (3x allowance in the tests); on a device they are read, not gated. */
export const PROXY_LIMITS = { draws: 30, triangles: 90_000, buildMs: 150, jsonBytes: 250_000, pickMs: 5 } as const;

// ───────────────────────────── profile ─────────────────────────────

export interface PerfProfile {
  units: number;
  levels: number;
  /** Vertices of the typical outline; null = the generator's own 12-20 (never 0). The view simplifies a ring above its cap of 32. */
  vertices: number | null;
  /** Every unit on every level (the 400 unit-level worst case). */
  stacked: boolean;
  seed: number;
}

export const DEFAULT_PROFILE: PerfProfile = { units: 50, levels: 8, vertices: null, stacked: false, seed: 1 };

const intParam = (raw: string | null, fallback: number, min: number, max: number): number => {
  if (raw === null || raw.trim() === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.trunc(n)));
};

/** `?units=&levels=&vertices=&stacked=&seed=`; garbage falls back to the default and numbers are clamped. */
export function parsePerfQuery(params: URLSearchParams): PerfProfile {
  const vertices = params.get('vertices');
  return {
    units: intParam(params.get('units'), DEFAULT_PROFILE.units, 1, 200),
    levels: intParam(params.get('levels'), DEFAULT_PROFILE.levels, 1, 16),
    vertices: vertices === null || vertices.trim() === '' || !Number.isFinite(Number(vertices)) ? null : intParam(vertices, 12, 6, 64),
    stacked: params.get('stacked') === '1' || params.get('stacked') === 'true',
    seed: intParam(params.get('seed'), DEFAULT_PROFILE.seed, 0, 1_000_000),
  };
}

export const profileLabel = (p: PerfProfile): string =>
  `${p.units} units x ${p.levels} levels, vertices ${p.vertices ?? 'auto'}, stacked ${p.stacked ? 1 : 0}, seed ${p.seed}`;

const mm = (v: number): number => Math.round(v * 1000) / 1000 + 0;

/**
 * The API body of a profile: `bodyOfSynthetic(syntheticBuilding(..))` with every outline coordinate in millimetres, as the massing endpoint
 * serialises them (`buildings.massing.ts`: full doubles would push the JSON over its gate).
 */
export function perfBody(p: PerfProfile): MassingBody {
  const opts: SyntheticBuildingOptions = { stacked: p.stacked, ...(p.vertices === null ? {} : { vertices: p.vertices }) };
  const body = bodyOfSynthetic(syntheticBuilding(p.units, p.levels, p.seed, opts));
  return {
    levels: body.levels,
    units: body.units.map((u) => ({
      ...u,
      levels: u.levels.map((l) => ({ ...l, outline: l.outline.map((poly) => poly.map((ring) => ring.map((pt) => [mm(pt[0]!), mm(pt[1]!)]))) })),
    })),
  };
}

/** The body carries level ids only; the view labels its chips from these. */
export const perfLevels = (body: MassingBody): BuildingLevel[] =>
  body.levels.map((l) => ({ id: l.id, name: l.kind === 'GROUND' ? 'Zemin' : `${l.sortOrder}. Kat`, kind: l.kind, sortOrder: l.sortOrder, elevation: l.elevation }));

// ───────────────────────────── hard proxies ─────────────────────────────

export interface HardProxies {
  /** Unit prisms (a unit on three levels counts three). */
  unitLevels: number;
  /** The engine's non-empty meshes (per level units, slab, edge lines). */
  meshes: number;
  /** `meshes` + the view's ground and compass. */
  draws: number;
  triangles: number;
  /** Cold, one call: `massingToEngine` + `buildingMassing` + `buildingMeshes` (what the view does on its first render). */
  buildMs: number;
  /** `JSON.stringify(body).length` (the characters are ASCII). */
  jsonBytes: number;
  /** The slowest of a grid of 25 downward rays through every level's units mesh (three's raycast, no BVH) plus the range lookup, in ms. */
  pickMs: number;
}

/** The slowest tap of a 5 x 5 grid of vertical rays over the building, against the merged level meshes the view raycasts. */
function measurePick(massing: ReturnType<typeof buildingMassing>, geos: ReturnType<typeof levelGeometries>): number {
  const bounds = massingBounds(massing);
  if (!bounds) return 0;
  const material = new MeshBasicMaterial();
  const targets = geos.flatMap((g) => (g.units ? [{ mesh: new Mesh(g.units as BufferGeometry, material), ranges: g.ranges }] : []));
  const objects = targets.map((m) => m.mesh);
  const raycaster = new Raycaster();
  const down = new Vector3(0, -1, 0);
  let worst = 0;
  for (let i = 0; i < 5; i++) {
    for (let j = 0; j < 5; j++) {
      const x = bounds.min[0] + ((bounds.max[0] - bounds.min[0]) * (i + 0.5)) / 5;
      const z = bounds.min[2] + ((bounds.max[2] - bounds.min[2]) * (j + 0.5)) / 5;
      raycaster.set(new Vector3(x, bounds.max[1] + 1, z), down);
      const t0 = performance.now();
      const hit = raycaster.intersectObjects(objects, false)[0];
      if (hit && hit.faceIndex != null) unitAtFace(targets.find((m) => m.mesh === hit.object)!.ranges, hit.faceIndex);
      worst = Math.max(worst, performance.now() - t0);
    }
  }
  material.dispose();
  return worst;
}

/** The numbers the page shows beside the canvas and the CI test asserts. Builds the massing and the meshes once (twice the memory of the view for a moment). */
export function measureProxies(body: MassingBody): HardProxies {
  const t0 = performance.now();
  const massing = buildingMassing(massingToEngine(body));
  const meshes = buildingMeshes(massing);
  const buildMs = performance.now() - t0;
  const geos = levelGeometries(meshes);
  const pickMs = measurePick(massing, geos);
  disposeLevelGeometries(geos);
  return {
    unitLevels: massingPrismCount(massing),
    meshes: meshes.stats.meshes,
    draws: meshes.stats.meshes + VIEW_EXTRA_DRAWS,
    triangles: meshes.stats.triangles,
    buildMs,
    jsonBytes: JSON.stringify(body).length,
    pickMs,
  };
}

// ───────────────────────────── fps sampler ─────────────────────────────

/**
 * 1 s buckets of frame callbacks, like `PerfMeter` but over the whole run instead of a rolling 20 s. `tick(now)` is called once per frame
 * and returns true when a bucket just closed. A gap of 2 s or more (tab hidden, loop paused) drops that bucket.
 */
export function createFpsSampler(start: number): { tick: (now: number) => boolean; buckets: number[] } {
  const buckets: number[] = [];
  let frames = 0;
  let bucketStart = start;
  return {
    buckets,
    tick(now: number) {
      frames += 1;
      const elapsed = now - bucketStart;
      if (elapsed < 1000) return false;
      if (elapsed < 2000) buckets.push((frames * 1000) / elapsed);
      frames = 0;
      bucketStart = now;
      return true;
    },
  };
}

// ───────────────────────────── automatic orbit ─────────────────────────────

/** What the orbit needs of the scene: the camera, the controls' target, the controls' `update` and the canvas `invalidate`. */
export interface OrbitHandle {
  camera: { position: { x: number; y: number; z: number; set: (x: number, y: number, z: number) => unknown } };
  target: { x: number; y: number; z: number };
  update: () => void;
  invalidate: () => void;
}

/**
 * A continuous slow orbit around the controls' target (one turn per 30 s, the tilt kept) with a zoom breath of +-30 % (20 s), a pure
 * function of the elapsed seconds so the load does not depend on the frame rate. `restore` puts the camera back where it started.
 */
export function startOrbit(h: OrbitHandle): { step: (tSec: number) => void; restore: () => void } {
  const start = { x: h.camera.position.x, y: h.camera.position.y, z: h.camera.position.z };
  const target = { x: h.target.x, y: h.target.y, z: h.target.z };
  const ox = start.x - target.x, oy = start.y - target.y, oz = start.z - target.z;
  const place = (x: number, y: number, z: number) => {
    h.camera.position.set(x, y, z);
    h.update();
    h.invalidate();
  };
  return {
    step(tSec) {
      const a = (2 * Math.PI * tSec) / ORBIT_PERIOD_SEC;
      const k = 1 + ZOOM_AMPLITUDE * Math.sin((2 * Math.PI * tSec) / ZOOM_PERIOD_SEC);
      const c = Math.cos(a), s = Math.sin(a);
      place(target.x + (ox * c + oz * s) * k, target.y + oy * k, target.z + (-ox * s + oz * c) * k);
    },
    restore: () => place(start.x, start.y, start.z),
  };
}

// ───────────────────────────── the pasted line ─────────────────────────────

export interface PerfResult {
  profile: PerfProfile;
  p50: number;
  p10: number;
  avg: number;
  /** Seconds measured (the number of one-second buckets). */
  seconds: number;
  /** The run was stopped before the full window. */
  partial: boolean;
  draws: number;
  triangles: number;
  /** `renderer` = `renderer.info` of the last frame (dev server only); `engine` = the engine's mesh stats plus the view's two draws. */
  source: 'renderer' | 'engine';
  buildMs: number;
  jsonBytes: number;
  pickMs: number;
  /** Free text from the tester: device model, iOS version, mode ("Low Power", "CPU 4x"). */
  note: string;
  userAgent: string;
  date: string;
}

const oneLine = (s: string): string => s.replace(/[\r\n|]+/g, ' ').replace(/\s+/g, ' ').trim();

/** One line for the table of `P3-gates.md`; fields separated by " | ", the free text cannot break the line or a separator. */
export function resultLine(r: PerfResult): string {
  return [
    'building-perf',
    profileLabel(r.profile),
    r.partial ? `PARTIAL ${r.seconds} s` : `${r.seconds} s`,
    `p50 ${r.p50}`,
    `p10 ${r.p10}`,
    `avg ${r.avg}`,
    `draws ${r.draws} (${r.source})`,
    `tris ${r.triangles}`,
    `build ${Math.round(r.buildMs)} ms`,
    `json ${(r.jsonBytes / 1000).toFixed(1)} kB`,
    `pick ${r.pickMs.toFixed(2)} ms`,
    `note ${oneLine(r.note) || '-'}`,
    oneLine(r.userAgent) || '-',
    r.date,
  ].join(' | ');
}
