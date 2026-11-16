// P3-8a Rev 3 slice R3-9: the pure half of the perf gate page (query, profiles, hard proxies, orbit, fps sampler, the copied line).
import { PerspectiveCamera, Vector3 } from 'three';
import { describe, expect, it } from 'vitest';
import { syntheticBuilding } from '@keyif/scene-engine';
import { perfBudget } from '../test-perf-budget';
import {
  createFpsSampler, DEFAULT_PROFILE, measureProxies, ORBIT_SECONDS, parsePerfQuery, perfBody, perfLevels, PROXY_LIMITS, profileLabel, resultLine, startOrbit,
  type OrbitHandle, type PerfResult,
} from './buildingPerf';
import { bodyOfSynthetic } from './buildingView3dKit';

const q = (s: string) => new URLSearchParams(s);

describe('parsePerfQuery', () => {
  it('has the R3.7 defaults: 50 units, 8 levels, the generator\'s own 12-20 vertices, not stacked, seed 1', () => {
    expect(parsePerfQuery(q(''))).toEqual({ units: 50, levels: 8, vertices: null, stacked: false, seed: 1 });
    expect(DEFAULT_PROFILE).toEqual({ units: 50, levels: 8, vertices: null, stacked: false, seed: 1 });
  });
  it('reads units, levels, vertices, stacked and seed', () => {
    expect(parsePerfQuery(q('units=12&levels=3&vertices=32&stacked=1&seed=7&perf=1'))).toEqual({ units: 12, levels: 3, vertices: 32, stacked: true, seed: 7 });
  });
  it('a missing vertices stays null (undefined for the generator), never 0', () => {
    expect(parsePerfQuery(q('units=5')).vertices).toBeNull();
    expect(parsePerfQuery(q('vertices=')).vertices).toBeNull();
  });
  it('clamps to sane ranges and falls back on garbage', () => {
    expect(parsePerfQuery(q('units=0&levels=0&vertices=2'))).toMatchObject({ units: 1, levels: 1, vertices: 6 });
    expect(parsePerfQuery(q('units=100000&levels=999&vertices=9999'))).toMatchObject({ units: 200, levels: 16, vertices: 64 });
    expect(parsePerfQuery(q('units=abc&levels=-3&seed=x&stacked=maybe'))).toMatchObject({ units: 50, levels: 1, seed: 1, stacked: false });
    expect(parsePerfQuery(q('units=7.9')).units).toBe(7);
  });
  it('labels a profile for the copied line', () => {
    expect(profileLabel(parsePerfQuery(q('')))).toBe('50 units x 8 levels, vertices auto, stacked 0, seed 1');
    expect(profileLabel(parsePerfQuery(q('vertices=32&stacked=1')))).toBe('50 units x 8 levels, vertices 32, stacked 1, seed 1');
  });
});

describe('perfBody', () => {
  it('builds the profile: unit and level counts, level names, no API shape surprises', () => {
    const body = perfBody({ units: 50, levels: 8, vertices: null, stacked: false, seed: 1 });
    expect(body.units).toHaveLength(50);
    expect(body.levels).toHaveLength(8);
    expect(body.units.reduce((s, u) => s + u.levels.length, 0)).toBe(50);
    const stacked = perfBody({ units: 50, levels: 8, vertices: 32, stacked: true, seed: 1 });
    expect(stacked.units.reduce((s, u) => s + u.levels.length, 0)).toBe(400);
  });
  it('is deterministic and rounds outline coordinates to the millimetre like the massing endpoint', () => {
    const p = { units: 20, levels: 4, vertices: 32, stacked: false, seed: 3 };
    expect(perfBody(p)).toEqual(perfBody(p));
    for (const u of perfBody(p).units) for (const l of u.levels) for (const poly of l.outline) for (const ring of poly) for (const pt of ring) {
      expect(Math.round(pt[0]! * 1000) / 1000).toBe(pt[0]);
      expect(Math.round(pt[1]! * 1000) / 1000).toBe(pt[1]);
    }
  });
  it('names the levels (the body carries ids only)', () => {
    const levels = perfLevels(perfBody({ units: 5, levels: 3, vertices: null, stacked: false, seed: 1 }));
    expect(levels.map((l) => l.id)).toEqual(['L0', 'L1', 'L2']);
    expect(levels.every((l) => l.name.length > 0)).toBe(true);
  });
});

describe('hard proxies on the three device profiles (the numbers the page shows)', () => {
  // R3.7 gates the build time of 50 x 8 (<= 150 ms, scaled by PERF_BUDGET_SCALE on CI). The 400 unit-level worst case is a stress profile: its
  // build takes about four times as long (finding B1 in P3-gates.md), so it only has a tripwire against a regression, not the R3.7 limit.
  const profiles: [string, string, number][] = [
    ['default 50 x 8 (12-20 vertices)', '', PROXY_LIMITS.buildMs],
    ['50 x 8 at the 32-vertex cap', 'vertices=32', PROXY_LIMITS.buildMs],
    ['worst: 400 unit-levels at the 32-vertex cap (stress, tripwire only)', 'vertices=32&stacked=1', 1500],
  ];
  for (const [name, query, buildLimit] of profiles) {
    it(`${name}: draws <= ${PROXY_LIMITS.draws}, triangles <= ${PROXY_LIMITS.triangles}, JSON <= ${PROXY_LIMITS.jsonBytes} B, build <= ${buildLimit} ms, pick <= ${PROXY_LIMITS.pickMs} ms`, () => {
      const body = perfBody(parsePerfQuery(q(query)));
      // Best of three (like the engine test): one sample would fail on a GC pause or a loaded CI thread. The page itself shows the cold first call.
      const runs = [measureProxies(body), measureProxies(body), measureProxies(body)];
      const p = { ...runs[0]!, buildMs: Math.min(...runs.map((r) => r.buildMs)), pickMs: Math.min(...runs.map((r) => r.pickMs)) };
      console.info(`[R3-9 proxies] ${name}: draws ${p.draws}, meshes ${p.meshes}, triangles ${p.triangles}, unit-levels ${p.unitLevels}, build (best of 3) ${p.buildMs.toFixed(1)} ms, JSON ${(p.jsonBytes / 1000).toFixed(1)} kB, slowest tap (best of 3) ${p.pickMs.toFixed(2)} ms`);
      expect(p.draws).toBeLessThanOrEqual(PROXY_LIMITS.draws);
      expect(p.triangles).toBeLessThanOrEqual(PROXY_LIMITS.triangles);
      expect(p.triangles).toBeGreaterThan(0);
      expect(p.jsonBytes).toBeLessThanOrEqual(PROXY_LIMITS.jsonBytes);
      expect(p.buildMs).toBeLessThanOrEqual(perfBudget(buildLimit));
      expect(p.pickMs).toBeLessThanOrEqual(perfBudget(PROXY_LIMITS.pickMs));
    });
  }
  it('draws are the engine\'s non-empty meshes plus the ground and the compass; unit-levels are counted from the body', () => {
    const body = perfBody(parsePerfQuery(q('units=10&levels=2')));
    const p = measureProxies(body);
    expect(p.draws).toBe(p.meshes + 2);
    expect(p.unitLevels).toBe(10);
  });
  it('JSON size is the size of the body that bodyOfSynthetic returns once the outlines are in millimetres (the page does not hide full-double bloat)', () => {
    const raw = JSON.stringify(bodyOfSynthetic(syntheticBuilding(50, 8, 1, { vertices: 32, stacked: true }))).length;
    const wire = measureProxies(perfBody(parsePerfQuery(q('vertices=32&stacked=1')))).jsonBytes;
    expect(wire).toBeLessThan(raw);
  });
});

describe('createFpsSampler', () => {
  it('buckets frames per second and reports when a bucket closes', () => {
    const s = createFpsSampler(0);
    let closed = 0;
    for (let t = 1000 / 60; t <= 3100; t += 1000 / 60) if (s.tick(t)) closed += 1;
    expect(closed).toBe(3);
    expect(s.buckets).toHaveLength(3);
    for (const b of s.buckets) expect(b).toBeGreaterThan(58);
  });
  it('drops a bucket after a gap of 2 s or more (tab hidden)', () => {
    const s = createFpsSampler(0);
    s.tick(500);
    s.tick(2600);
    expect(s.buckets).toEqual([]);
    s.tick(3600);
    expect(s.buckets).toHaveLength(1);
  });
});

const handle = (): OrbitHandle & { camera: PerspectiveCamera; target: Vector3; updates: number; invalidated: number } => {
  const camera = new PerspectiveCamera();
  camera.position.set(30, 25, 30);
  const h = {
    camera,
    target: new Vector3(5, 4, 5),
    updates: 0,
    invalidated: 0,
    update() { h.updates += 1; },
    invalidate() { h.invalidated += 1; },
  };
  return h;
};

describe('startOrbit', () => {
  it('turns the camera around its target and breathes the distance, and puts it back on restore', () => {
    const h = handle();
    const start = h.camera.position.clone();
    const d0 = start.distanceTo(h.target);
    const orbit = startOrbit(h);
    const seen: Vector3[] = [];
    let minD = Infinity, maxD = 0;
    for (let t = 0; t <= ORBIT_SECONDS; t += 0.5) {
      orbit.step(t);
      seen.push(h.camera.position.clone());
      const d = h.camera.position.distanceTo(h.target);
      minD = Math.min(minD, d);
      maxD = Math.max(maxD, d);
    }
    expect(seen[0]!.distanceTo(start)).toBeLessThan(1e-9);
    expect(seen[20]!.distanceTo(start)).toBeGreaterThan(5);
    expect(minD).toBeLessThan(d0 * 0.8);
    expect(maxD).toBeGreaterThan(d0 * 1.2);
    // the height-to-distance ratio (the tilt) is kept
    for (const p of seen) expect((p.y - h.target.y) / p.distanceTo(h.target)).toBeCloseTo((start.y - h.target.y) / d0, 9);
    expect(h.updates).toBe(seen.length);
    expect(h.invalidated).toBe(seen.length);
    orbit.restore();
    expect(h.camera.position.distanceTo(start)).toBeLessThan(1e-9);
  });
  it('keeps the distance inside 0.7x - 1.3x of the start, so the controls\' min and max distance never clamp it', () => {
    const h = handle();
    const d0 = h.camera.position.distanceTo(h.target);
    const orbit = startOrbit(h);
    for (let t = 0; t <= 120; t += 0.1) {
      orbit.step(t);
      const k = h.camera.position.distanceTo(h.target) / d0;
      expect(k).toBeGreaterThanOrEqual(0.7 - 1e-9);
      expect(k).toBeLessThanOrEqual(1.3 + 1e-9);
    }
  });
});

const base = (over: Partial<PerfResult> = {}): PerfResult => ({
  profile: { units: 50, levels: 8, vertices: 32, stacked: false, seed: 1 },
  p50: 58.4, p10: 51.2, avg: 57.9, seconds: 60, partial: false,
  draws: 26, triangles: 18234, source: 'renderer', buildMs: 23.4, jsonBytes: 31_250, pickMs: 0.42,
  note: 'iPhone Low Power', userAgent: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_1 like Mac OS X)', date: '2026-11-15',
  ...over,
});

describe('resultLine', () => {
  it('is one line with the profile, p50, p10, draws, triangles, the proxies, the note and the user agent', () => {
    const line = resultLine(base());
    expect(line).not.toMatch(/\n/);
    for (const part of ['50 units x 8 levels, vertices 32, stacked 0, seed 1', 'p50 58.4', 'p10 51.2', 'avg 57.9', '60 s', 'draws 26 (renderer)', 'tris 18234', 'build 23 ms', 'json 31.3 kB', 'pick 0.42 ms', 'note iPhone Low Power', 'iPhone OS 18_1', '2026-11-15']) {
      expect(line).toContain(part);
    }
  });
  it('marks a stopped run PARTIAL with its seconds, and names the engine as the source when there is no renderer', () => {
    const line = resultLine(base({ partial: true, seconds: 23, source: 'engine', note: '' }));
    expect(line).toContain('PARTIAL 23 s');
    expect(line).toContain('draws 26 (engine)');
    expect(line).toContain('note -');
  });
  it('never lets the note or the user agent break the line or the field separator', () => {
    const line = resultLine(base({ note: 'a | b\nc', userAgent: 'x|y\r\nz' }));
    expect(line.split('\n')).toHaveLength(1);
    expect(line.split(' | ').length).toBe(resultLine(base()).split(' | ').length);
  });
});
