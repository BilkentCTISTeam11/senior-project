import { withoutRebase } from '../capture/floorCandidates';
import { deriveLevel, deriveLevelCandidate } from '../capture/levels';
import { normalizeCapture, rebaseInput, rebaseStairEvidence } from '../capture/normalizeCapture';
import { captureTransform, sampleScanV2 } from '../capture/sample';
import { scanHints } from '../capture/scanHints';
import { discardCapture, removeObject, reviewCapture, updateLevel, useCaptureStore } from '../capture/store';
import type { CaptureMark, CaptureResultV2, CaptureResult } from '../capture/types';
import { architecture, edge, floorLevels, rectangle, region, salonStep } from '../capture/__fixtures__/floorArchitecture';

const scanWith = (floor: ReturnType<typeof floorLevels> | undefined, patch: Parameters<typeof architecture>[1] = {}): CaptureResultV2 =>
  ({ ...sampleScanV2(), architecture: architecture(floor, patch) });
const candidates = (floor: ReturnType<typeof floorLevels>, patch: Parameters<typeof architecture>[1] = {}) => normalizeCapture(scanWith(floor, patch)).meta.floor;
const stairsBox = (x = 2, z = 0.5) => ({ identifier: 'step', category: 'Stairs', transform: captureTransform(x, 0.2, z), dimensions: { x: 2, y: 0.4, z: 1 } });

describe('shapes', () => {
  it('a 30 cm step wall to wall becomes a split, ends on the walls, never enabled', () => {
    const { proposal, candidates: all } = candidates(floorLevels([salonStep()]))!;
    expect(all).toHaveLength(1);
    expect(proposal).toMatchObject({ drawable: true, proposed: true, shape: 'split', elevation: 0.3, confidence: 'HIGH', rebase: 0 });
    expect(proposal!.split).toEqual({ a: [3, 0], b: [3, 4], side: -1 });
    expect(proposal!.raised).toEqual({ id: 'r-0', x: 3, z: 0, width: 2, depth: 4, elevation: 0.3, split: proposal!.split });
    expect(proposal!.level).toBeUndefined();
  });
  it('a line that stops 8 cm short of the walls still reaches them; 15 cm does not', () => {
    const short = (gap: number) => candidates(floorLevels([region(rectangle(3, 0, 5, 4), 0.3, { edges: [edge([3, gap], [3, 4 - gap])] })]))!.candidates[0]!;
    expect(short(0.08)).toMatchObject({ drawable: true, shape: 'split', split: { a: [3, 0], b: [3, 4] } });
    // 15 cm short: no split, but the region is a rectangle against two walls, so the rectangle path takes it.
    expect(short(0.15)).toMatchObject({ drawable: true, shape: 'wall' });
  });
  it('a diagonal step line is a split', () => {
    const diagonal = region([[2, 0], [5, 0], [5, 4], [4, 4]], 0.25, { edges: [edge([2, 0], [4, 4])] });
    const c = candidates(floorLevels([diagonal]))!.candidates[0]!;
    expect(c).toMatchObject({ drawable: true, shape: 'split', split: { a: [2, 0], b: [4, 4], side: -1 } });
  });
  it('a rectangle against two walls is today\'s wall-attached level', () => {
    const c = candidates(floorLevels([region(rectangle(3, 0, 5, 2), 0.3, { edges: [edge([3, 0], [3, 2]), edge([3, 2], [5, 2])] })]))!.candidates[0]!;
    expect(c).toMatchObject({ drawable: true, shape: 'wall', level: { enabled: false, wallIndex: 0, along: 3, length: 2, depth: 2, elevation: 0.3 } });
    expect(c.raised).toEqual({ id: 'r-0', x: 3, z: 0, width: 2, depth: 2, elevation: 0.3 });
  });
  it('a raised ring around a sunken centre is measured but not drawable', () => {
    const ring = region(rectangle(1, 1, 4, 3), 0.2, { holes: [rectangle(1.8, 1.5, 3.2, 2.5)], edges: [edge([1, 1], [4, 1])] });
    expect(candidates(floorLevels([ring]))!.candidates[0]).toMatchObject({ drawable: false, reason: 'shape', proposed: false, elevation: 0.2 });
  });
  it('a region below the base, above 1 m or without headroom is measured only', () => {
    const c = candidates(floorLevels([region(rectangle(1, 1, 3, 3), -0.2), region(rectangle(3, 0, 5, 4), 1.2), region(rectangle(0, 0, 2, 2), 0.95)]))!.candidates;
    expect(c.map((x) => [x.drawable, x.reason])).toEqual([[false, 'range'], [false, 'range'], [false, 'headroom']]);
  });
  it('a rectangle off the room axes (10 degrees) is not representable', () => {
    const t = Math.tan(10 * Math.PI / 180);
    const tilted = region([[3, 0], [5, 0], [5 + 2 * t, 2], [3 + 2 * t, 2]], 0.3);
    expect(candidates(floorLevels([tilted]))!.candidates[0]).toMatchObject({ drawable: false, reason: 'shape' });
  });
  it('a flat room has no candidate, no proposal and an ordinary result', () => {
    const floor = candidates(floorLevels([]))!;
    expect(floor.candidates).toEqual([]);
    expect(floor.proposal).toBeUndefined();
  });
  it('an unreachable region is kept as a LOW candidate, listed last, never first', () => {
    const odd = { ...region(rectangle(3, 0, 5, 4), 0.3, { edges: [edge([3, 0], [3, 4])], reachable: false }), area: 8 };
    const small = region(rectangle(0, 0, 1.5, 1.5), 0.15, { confidence: 'LOW' });
    const c = candidates(floorLevels([odd, small]))!.candidates;
    expect(c.map((x) => [x.regionIndex, x.confidence, !!x.unreachable, x.proposed])).toEqual([[1, 'LOW', false, true], [0, 'LOW', true, false]]);
  });
  it('a step under 30 cm deep or 0.25 m2 is measured only', () => {
    const c = candidates(floorLevels([region(rectangle(3, 0, 5, 0.25), 0.3), region(rectangle(0, 0, 0.4, 0.5), 0.3), region(rectangle(3, 0, 5, 4), 0.3, { edges: [edge([3, 0], [3, 4])] })]))!.candidates;
    expect(c.map((x) => [x.regionIndex, x.drawable, x.reason])).toEqual([[2, true, undefined], [0, false, 'size'], [1, false, 'size']]);
  });
});

describe('proposal and confirmation rules', () => {
  it('one area is proposed (highest confidence, then largest); the others are listed as measured heights; LOW is last and off', () => {
    const low = { ...salonStep(0.3), confidence: 'LOW' as const };
    const mid = region(rectangle(0, 0, 1.5, 1.5), 0.15, { confidence: 'MEDIUM', edges: [] });
    const floor = candidates(floorLevels([low, mid]))!;
    expect(floor.candidates.map((c) => [c.regionIndex, c.proposed, c.confidence])).toEqual([[1, true, 'MEDIUM'], [0, false, 'LOW']]);
    expect(floor.proposal!.regionIndex).toBe(1);
    expect(floor.proposal!.level?.enabled).toBe(false);
    const only = candidates(floorLevels([low]))!.proposal!;
    expect(only).toMatchObject({ confidence: 'LOW', drawable: true });
    expect(deriveLevel(normalizeCapture(scanWith(floorLevels([mid]))).input, normalizeCapture(scanWith(floorLevels([mid]))).meta, null).level?.enabled).toBe(false);
  });
  it('flags a step edge that was not observed', () => {
    const c = candidates(floorLevels([region(rectangle(3, 0, 5, 4), 0.3, { edges: [edge([3, 0], [3, 4], { observed: 0.3 })] })]))!.candidates[0]!;
    expect(c.edgeUnobserved).toBe(true);
  });
  it('a ramp is counted, never offered', () => {
    expect(candidates(floorLevels([], { ramps: [{ polygon: rectangle(1, 1, 2, 2), low: 0, high: 0.2 }] }))).toMatchObject({ ramps: 1, candidates: [] });
  });
  it('is ignored when unaligned, unknown version, unknown family, unplaced or malformed; the result stays byte-identical', () => {
    const plain = JSON.stringify(normalizeCapture(sampleScanV2()));
    const floor = floorLevels([salonStep()]);
    const variants: CaptureResultV2[] = [
      scanWith(floor, { alignment: { ...architecture(floor).alignment, applied: 'none' } }),
      scanWith({ ...floor, ramps: {} as never }),
      scanWith({ ...floor, ramps: [null] as never }),
      scanWith({ ...floor, unknown: 3 as never }),
      scanWith({ ...floor, baseOffset: 0.1 }),
      { ...scanWith(floor), architecture: { ...architecture(floor), version: 2 as never } },
      scanWith({ ...floor, analysis: 'zz9-1' }),
      scanWith({ ...floor, unplaced: true }),
      scanWith({ ...floor, regions: [{ ...salonStep(), polygon: [[0, NaN], [1, 0], [1, 1]] }] }),
      scanWith(undefined),
    ];
    for (const raw of variants) {
      const out = normalizeCapture(raw);
      expect(out.meta.floor).toBeUndefined();
      expect(JSON.stringify(out)).toBe(plain);
    }
  });
  it('a scan without architecture and one with a flat floor give the same room', () => {
    const plain = normalizeCapture(sampleScanV2());
    const flat = normalizeCapture(scanWith(floorLevels([])));
    expect(flat.input).toEqual(plain.input);
    expect(flat.warnings).toEqual(plain.warnings);
    expect(flat.meta.objects).toEqual(plain.meta.objects);
  });
});

describe('stairs boxes', () => {
  const withBox = (floor: ReturnType<typeof floorLevels>) => {
    const raw = scanWith(floor);
    raw.objects = [...raw.objects, { ...stairsBox(), confidence: 'high', story: 0 }];
    return raw;
  };
  const boxIndex = (raw: CaptureResultV2) => normalizeCapture(raw).input.capturedObjects.findIndex((o) => o.rawCategory === 'stairs');
  it('a box on a flat, observed floor is vetoed: no candidate, no LEVEL_CHANGE hint, the object stays', () => {
    const raw = withBox(floorLevels([], { boxChecks: [{ centre: [2, 0.5], height: 0.4, observed: 0.9, elevation: 0.01, spread: 0.01 }] }));
    const out = normalizeCapture(raw);
    const index = boxIndex(raw);
    expect(out.meta.floor!.vetoed).toEqual([index]);
    expect(out.input.capturedObjects[index]).toBeDefined();
    expect(deriveLevelCandidate(out.input, out.meta)).toBeNull();
    expect(scanHints(raw, out).some((hint) => hint.code === 'LEVEL_CHANGE')).toBe(false);
    // Without the architecture the same box proposes a platform and hints a level change.
    const old = normalizeCapture({ ...raw, architecture: undefined });
    expect(deriveLevelCandidate(old.input, old.meta)).not.toBeNull();
    expect(scanHints(raw, old).some((hint) => hint.code === 'LEVEL_CHANGE')).toBe(true);
  });
  it('a depth region under the box replaces the box candidate, and the box leaves the raised area', () => {
    const raw = withBox(floorLevels([region(rectangle(1, 0, 3, 1), 0.3)], { boxChecks: [{ centre: [2, 0.5], height: 0.4, observed: 0.9, elevation: 0.3, spread: 0.01 }] }));
    const out = normalizeCapture(raw);
    const index = boxIndex(raw);
    expect(out.meta.floor!.converted).toEqual([index]);
    const proposal = deriveLevelCandidate(out.input, out.meta)!;
    expect(proposal).toMatchObject({ source: 'depth', level: { enabled: false, wallIndex: 0, along: 1, length: 2, depth: 1, elevation: 0.3, convertedIndices: [index] } });
    expect(proposal.level.sourceIndex).toBeUndefined();
    const derived = deriveLevel(out.input, out.meta, { ...proposal.level, enabled: true });
    expect(derived.savedArea).toEqual({ id: 'r-0', x: 1, z: 0, width: 2, depth: 1, elevation: 0.3,
      origin: { source: 'SCAN', confidence: 'HIGH', scanElevation: 0.3, analysis: 'lv2-1' } });
    expect(derived.convertedIds).toEqual([index]);
    // Declined: nothing converts.
    expect(deriveLevel(out.input, out.meta, null).convertedIds).toEqual([]);
  });
  it('a box the depth scan did not observe keeps today\'s candidate, marked unobserved', () => {
    const raw = withBox(floorLevels([], { boxChecks: [{ centre: [2, 0.5], height: 0.4, observed: 0.2, elevation: null, spread: null }] }));
    const out = normalizeCapture(raw);
    const old = normalizeCapture({ ...raw, architecture: undefined });
    expect(out.meta.floor!.unobserved).toEqual([boxIndex(raw)]);
    expect(deriveLevelCandidate(out.input, out.meta)).toEqual({ ...deriveLevelCandidate(old.input, old.meta), low: true });
  });
  it('matches boxes by centre, not by index', () => {
    const raw = withBox(floorLevels([], { boxChecks: [{ centre: [4.5, 3.5], height: 0.4, observed: 0.9, elevation: 0, spread: 0 }] }));
    expect(normalizeCapture(raw).meta.floor!.vetoed).toEqual([]);
  });
  it('falls back to today\'s path when the block is unusable', () => {
    const raw = { ...withBox(floorLevels([], { boxChecks: [{ centre: [2, 0.5], height: 0.4, observed: 0.9, elevation: 0, spread: 0 }] })) };
    raw.architecture = { ...raw.architecture!, alignment: { ...raw.architecture!.alignment, applied: 'none' } };
    const out = normalizeCapture(raw);
    expect(deriveLevelCandidate(out.input, out.meta)).not.toBeNull();
  });
});

describe('re-basing', () => {
  const marks: CaptureMark[] = [
    { key: 'lighting.chandelier', anchor: 'CEILING', surface: 'ceiling', position: [2, 2.6, 2], method: 'capturedRoom', reseated: true },
    { key: 'textiles.rug', anchor: 'FLOOR', surface: 'floor', position: [2, 0, 2], method: 'capturedRoom', reseated: true },
    { key: 'climate.radiator', anchor: 'WALL', surface: 'wall', position: [2, 0.7, 0], method: 'capturedRoom', reseated: true },
    { key: 'climate.radiator', anchor: 'WALL', surface: 'wall', position: [3, 0.1, 0], method: 'capturedRoom', reseated: true },
    { key: 'structure.wall', anchor: 'WALL', surface: 'wall', position: [4.9, 1.2, 2], method: 'capturedRoom', reseated: true },
    { key: 'openings.glass_door', anchor: 'WALL', surface: 'wall', position: [0, 1, 2], method: 'capturedRoom', reseated: true },
  ];
  const base = (offset: number) => {
    const raw = scanWith(floorLevels([salonStep()], { baseOffset: offset }));
    raw.marks = marks;
    // A window whose bottom lies under RoomPlan's floor (clamped by the normalizer) and one with a normal sill.
    raw.windows = [...raw.windows, { ...raw.windows[0]!, identifier: 'low', transform: captureTransform(2, 0.5, 4), dimensions: { x: 1, y: 1.2, z: 0.1 }, parentIdentifier: 'north' }];
    return raw;
  };
  const round = (value: unknown) => JSON.parse(JSON.stringify(value), (_k, v) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 : v));

  it('records no basis, and changes nothing, unless the base lies 3 cm or more below the floor', () => {
    expect(normalizeCapture(base(-0.02)).meta.floor!.rebaseBasis).toBeUndefined();
    expect(normalizeCapture(base(-0.02)).meta.objects.every((m) => m.rebase === undefined)).toBe(true);
    expect(normalizeCapture(base(-0.2)).meta.floor!.rebaseBasis).toBeDefined();
    expect(normalizeCapture(base(-0.2)).meta.floor!.proposal!.rebase).toBeCloseTo(0.2);
  });
  it('property: rebaseInput(normalize(raw)) equals normalize(raw) run with the lower floor', () => {
    for (const delta of [0.04, 0.2, 0.35]) {
      const raw = base(-delta);
      const out = normalizeCapture(raw);
      const lower = normalizeCapture({ ...raw, architecture: undefined }, { floorDrop: delta });
      expect(round(rebaseInput(out.input, out.meta, delta))).toEqual(round(lower.input));
      expect(lower.meta.frame!.floorY).toBeCloseTo(out.meta.frame!.floorY - delta);
    }
  });
  it('actually moves things: ceiling, objects, sills', () => {
    const out = normalizeCapture(base(-0.2));
    const moved = rebaseInput(out.input, out.meta, 0.2);
    expect(moved.ceilingHeight).toBeCloseTo(out.input.ceilingHeight + 0.2);
    expect(moved.capturedObjects[moved.capturedObjects.length - 2]!.position.y).toBeCloseTo(out.input.capturedObjects[out.input.capturedObjects.length - 2]!.position.y + 0.2);
    expect(moved.openings.some((o, i) => (o.sillHeight ?? 0) > (out.input.openings[i]!.sillHeight ?? 0))).toBe(true);
  });
  it('carries review edits and leaves the pre-rebase input untouched (undo = the stored input)', () => {
    const out = normalizeCapture(base(-0.2));
    const before = JSON.stringify(out.input);
    const sofa = out.input.capturedObjects.findIndex((o) => o.rawCategory === 'sofa');
    const radiator = out.input.capturedObjects.findIndex((o) => o.category === 'climate.radiator' && o.position.y > 0.3);
    const edited = { ...out.input, capturedObjects: out.input.capturedObjects.map((o, i) => (i === sofa || i === radiator ? { ...o, position: { ...o.position, y: 0.5 } } : o)) };
    const moved = rebaseInput(edited, out.meta, 0.2);
    expect(moved.capturedObjects[sofa]!.position.y).toBeCloseTo(0.7);
    expect(moved.capturedObjects[radiator]!.position.y).toBeCloseTo(0.7); // an edited mark shifts from its edited height
    expect(JSON.stringify(out.input)).toBe(before);
    expect(rebaseInput(out.input, out.meta, 0)).toBe(out.input);
  });
  it('re-checks headroom after the re-base and is off in home capture', () => {
    const tall = normalizeCapture(scanWith(floorLevels([region(rectangle(3, 0, 5, 4), 0.95, { edges: [edge([3, 0], [3, 4])] })], { baseOffset: -0.2 }))).meta.floor!;
    // 2.7 + 0.2 - 0.95 = 1.95 m of headroom once the floor is lowered; without the lowered floor it is 1.75 m.
    expect(tall.candidates[0]).toMatchObject({ drawable: true, rebase: expect.closeTo(0.2) });
    const home = withoutRebase(normalizeCapture(scanWith(floorLevels([salonStep()], { baseOffset: -0.2 }))).meta.floor!);
    expect(home.proposal).toBeUndefined();
    expect(home.candidates[0]).toMatchObject({ drawable: false, reason: 'homeRebase', proposed: false, rebase: 0 });
    const flush = normalizeCapture(scanWith(floorLevels([salonStep()]))).meta.floor!;
    expect(withoutRebase(flush)).toBe(flush);
  });
  it('shifts stair evidence heights, not plan coordinates', () => {
    const evidence = { version: 1 as const, roi: [[0, 0], [1, 0], [1, 1]] as [number, number][], patches: [{ elevation: 0.15, mad: 0.01, area: 0.5, samples: 100, hull: [[0, 0], [1, 0], [1, 1]] as [number, number][], centre: [0.5, 0.5] as [number, number] }], floorY: 0.1, cells: 10, roiCells: 20, extractor: 'lv6-1' };
    const moved = rebaseStairEvidence(evidence, 0.2);
    expect(moved.patches[0]).toMatchObject({ elevation: expect.closeTo(0.35), centre: [0.5, 0.5], hull: evidence.patches[0]!.hull });
    expect(moved.floorY).toBeCloseTo(-0.1);
    expect(moved.roi).toBe(evidence.roi);
  });
});

describe('store keeps the measured floor', () => {
  beforeEach(discardCapture);
  const rug = (x: number): CaptureMark => ({ key: 'textiles.rug', anchor: 'FLOOR', surface: 'floor', position: [x, 0, 2], method: 'capturedRoom', reseated: true });
  const open = () => {
    const raw = scanWith(floorLevels([region(rectangle(1, 0, 3, 1), 0.3)], { boxChecks: [{ centre: [2, 0.5], height: 0.4, observed: 0.9, elevation: 0.3, spread: 0 }] }));
    raw.marks = [rug(1), rug(2), rug(3), rug(4)];
    raw.objects = [...raw.objects, { ...stairsBox(), confidence: 'high', story: 0 }];
    reviewCapture(raw as CaptureResult, true, 'x');
    return raw;
  };
  it('every rebuild keeps meta.floor; removing an object renumbers the veto, converted and level indices exactly like sourceIndex', () => {
    open();
    const box = useCaptureStore.getState().input!.capturedObjects.findIndex((o) => o.rawCategory === 'stairs');
    expect(useCaptureStore.getState().meta!.floor!.converted).toEqual([box]);
    // Surgery: pretend a flat box (vetoed) and a converted one sit at known indices (manual marks are 0..2, the removable objects).
    const floor = useCaptureStore.getState().meta!.floor!;
    useCaptureStore.setState({ meta: { ...useCaptureStore.getState().meta!, floor: { ...floor, vetoed: [box, 2], converted: [1, box] } },
      level: { enabled: true, wallIndex: 0, along: 1, length: 2, depth: 1, elevation: 0.3, convertedIndices: [1, box], sourceIndex: 2 } });
    expect(removeObject(0)).toBe(true); // before everything: all shift down
    let state = useCaptureStore.getState();
    expect(state.meta!.floor).toMatchObject({ vetoed: [box - 1, 1], converted: [0, box - 1] });
    expect(state.level).toMatchObject({ convertedIndices: [0, box - 1], sourceIndex: 1 });
    expect(removeObject(0)).toBe(true); // at a converted index: it drops, later ones shift
    state = useCaptureStore.getState();
    expect(state.meta!.floor).toMatchObject({ vetoed: [box - 2, 0], converted: [box - 2] });
    expect(state.level).toMatchObject({ convertedIndices: [box - 2], sourceIndex: 0 });
    expect(removeObject(1)).toBe(true); // after the vetoed mark: nothing before it moves
    state = useCaptureStore.getState();
    expect(state.meta!.floor!.vetoed).toEqual([box - 3, 0]);
    expect(removeObject(0)).toBe(true); // the vetoed mark itself: its entry drops, the level source clears
    state = useCaptureStore.getState();
    expect(state.meta!.floor!.vetoed).toEqual([box - 4]);
    expect(state.level).toMatchObject({ enabled: false, sourceIndex: undefined });
    expect(state.meta!.floor).toBeDefined();
  });
  it('a veto survives every edit: the box never comes back as today\'s candidate', () => {
    const raw = scanWith(floorLevels([], { boxChecks: [{ centre: [2, 0.5], height: 0.4, observed: 0.9, elevation: 0, spread: 0 }] }));
    raw.marks = [rug(1)];
    raw.objects = [...raw.objects, { ...stairsBox(), confidence: 'high', story: 0 }];
    reviewCapture(raw as CaptureResult, true, 'x');
    expect(removeObject(0)).toBe(true);
    const { input, meta } = useCaptureStore.getState();
    expect(meta!.floor!.vetoed).toHaveLength(1);
    expect(deriveLevelCandidate(input!, meta)).toBeNull();
    expect(updateLevel({ enabled: true })).toBe(false);
  });
});

describe('realistic frames and surveys', () => {
  const walls = (raw: CaptureResultV2) => raw.walls;
  /** An L-shaped room (6 x 4 with a 2 x 1.5 notch), rotated 30 degrees and moved off the origin; `floor` is given in room coordinates. */
  const rotated = (regions: ReturnType<typeof region>[]) => {
    const angle = Math.PI / 6, ox = 10, oz = 7;
    const w = (p: [number, number]): [number, number] => [ox + p[0] * Math.cos(angle) - p[1] * Math.sin(angle), oz + p[0] * Math.sin(angle) + p[1] * Math.cos(angle)];
    const room: [number, number][] = [[0, 0], [6, 0], [6, 2.5], [4, 2.5], [4, 4], [0, 4]];
    const raw = { ...sampleScanV2(), objects: [], doors: [], windows: [], marks: undefined };
    raw.floors = [{ ...raw.floors[0]!, polygonCorners: room.map((p) => { const [x, z] = w(p); return { x, y: 0, z }; }) }];
    raw.walls = walls(raw).map((wall) => ({ ...wall, curve: undefined, polygonCorners: undefined }));
    raw.architecture = architecture(floorLevels(regions.map((r) => ({
      ...r, polygon: r.polygon.map(w), holes: r.holes.map((h) => h.map(w)), edges: r.edges.map((e) => ({ ...e, a: w(e.a), b: w(e.b) })),
    }))));
    return raw as CaptureResultV2;
  };
  const near = (a: readonly number[], b: readonly number[]) => a.forEach((v, i) => expect(v).toBeCloseTo(b[i]!, 2));

  it('rotated, offset L room: the 4 m step is a split with its ends on the walls in the room frame', () => {
    const step = region(rectangle(0, 0, 2, 4), 0.3, { edges: [edge([2, 0.05], [2, 3.95])] });
    const { proposal } = normalizeCapture(rotated([step])).meta.floor!;
    expect(proposal).toMatchObject({ shape: 'split', drawable: true, elevation: 0.3 });
    near(proposal!.split!.a, [2, 0]); near(proposal!.split!.b, [2, 4]);
    expect(proposal!.split!.side).toBe(1);
  });
  it('rotated, offset L room: a corner block is a wall-attached rectangle', () => {
    const block = region(rectangle(0, 0, 2, 2), 0.3);
    const { proposal } = normalizeCapture(rotated([block])).meta.floor!;
    expect(proposal).toMatchObject({ shape: 'wall', drawable: true });
    expect(proposal!.raised).toMatchObject({ x: 0, z: 0, width: 2, depth: 2, elevation: 0.3 });
  });
  const jag = (polygon: [number, number][], amount = 0.015) => polygon.flatMap((p, i) => {
    const q = polygon[(i + 1) % polygon.length]!;
    const mid: [number, number] = [(p[0] + q[0]) / 2 + (i % 2 ? amount : -amount), (p[1] + q[1]) / 2 + (i % 2 ? -amount : amount)];
    return [p, mid];
  });
  it('inset 5-8 cm from the walls, 1-2 degree skew and a jagged outline still give the wall-attached candidate', () => {
    const skew = Math.tan(1.5 * Math.PI / 180);
    const variants = [
      region(rectangle(3.0, 0.06, 4.93, 1.94), 0.3),
      region([[3.0, 0.07], [4.94 + 1.9 * skew, 0.07 + 0], [4.94, 1.93], [3.0 - 1.9 * skew, 1.93]], 0.3),
      region(jag(rectangle(3.0, 0.06, 4.93, 1.94)), 0.3),
    ];
    for (const r of variants) {
      const c = candidates(floorLevels([r]))!.candidates[0]!;
      expect(c).toMatchObject({ drawable: true, shape: 'wall', elevation: 0.3 });
      expect(c.raised!.width).toBeGreaterThan(1.7);
      expect(c.raised!.depth).toBeGreaterThan(1.7);
    }
  });
  it('inset, skewed and jagged wall-to-wall steps still give the split', () => {
    const skew = Math.tan(1.5 * Math.PI / 180);
    const variants = [
      region(rectangle(3.0, 0.07, 4.93, 3.93), 0.3, { edges: [edge([3.0, 0.07], [3.0, 3.93])] }),
      region([[3.0, 0.07], [4.93, 0.07], [4.93, 3.93], [3.0 + 3.86 * skew, 3.93]], 0.3, { edges: [edge([3.0, 0.07], [3.0 + 3.86 * skew, 3.93])] }),
      region(jag(rectangle(3.0, 0.07, 4.93, 3.93)), 0.3, { edges: [edge([3.0, 0.07], [3.0, 3.93])] }),
    ];
    for (const r of variants) {
      expect(candidates(floorLevels([r]))!.candidates[0]).toMatchObject({ drawable: true, shape: 'split', elevation: 0.3 });
    }
  });
});
