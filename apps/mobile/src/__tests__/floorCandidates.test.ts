import { usableFloor, withoutRebase } from '../capture/floorCandidates';
import lv2StubBlock from '../capture/__fixtures__/lv2StubBlock.json';
import { deriveLevel, deriveLevelCandidate } from '../capture/levels';
import { normalizeCapture, rebaseInput, rebaseStairEvidence } from '../capture/normalizeCapture';
import { captureTransform, sampleScanV2 } from '../capture/sample';
import { scanHints } from '../capture/scanHints';
import { discardCapture, removeObject, reviewCapture, updateLevel, useCaptureStore } from '../capture/store';
import type { CaptureMark, CaptureResultV2, CaptureResult } from '../capture/types';
import { architecture, edge, floorLevels, rectangle, region, salonStep } from '../capture/__fixtures__/floorArchitecture';
import { alcove, kitchenSide, tableBite, lRoom, roomInput, stairsObject, stubEdge, stubFloor } from '../capture/__fixtures__/floorPolygon';
import { acceptPolygon, deriveFloorCandidates } from '../capture/floorCandidates';
import { polygonStepArea } from '../capture/floorStep';
import { finalizePolygon, roundRoom, validatedPolygonArea } from '../capture/polygonStep';
import { validateRaisedAreas } from '@keyif/scene-engine';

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
      scanWith({ ...floor, baseOffset: 0.031 }),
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

  it('records no basis, and changes nothing, unless the base lies 5 cm or more below the floor', () => {
    expect(normalizeCapture(base(-0.04)).meta.floor!.rebaseBasis).toBeUndefined();
    expect(normalizeCapture(base(-0.04)).meta.floor!.proposal!.rebase).toBe(0);
    expect(normalizeCapture(base(-0.05)).meta.floor!.rebaseBasis).toBeDefined();
    expect(normalizeCapture(base(-0.02)).meta.floor!.rebaseBasis).toBeUndefined();
    expect(normalizeCapture(base(-0.02)).meta.objects.every((m) => m.rebase === undefined)).toBe(true);
    expect(normalizeCapture(base(-0.2)).meta.floor!.rebaseBasis).toBeDefined();
    expect(normalizeCapture(base(-0.2)).meta.floor!.proposal!.rebase).toBeCloseTo(0.2);
  });
  it('property: rebaseInput(normalize(raw)) equals normalize(raw) run with the lower floor', () => {
    for (const delta of [0.05, 0.2, 0.35]) {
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

describe('re-base bands (Rev 3)', () => {
  it('3 to 5 cm below: no re-base; a region as high as the offset over more than half the room is LOW, anything else keeps its confidence', () => {
    const whole = region(rectangle(0, 0, 5, 4), 0.04, { edges: [edge([0, 0], [5, 0])], confidence: 'HIGH' });
    expect(candidates(floorLevels([whole], { baseOffset: -0.04 }))!.candidates[0]).toMatchObject({ confidence: 'LOW', rebase: 0 });
    expect(candidates(floorLevels([whole], { baseOffset: -0.06 }))!.candidates[0]).toMatchObject({ confidence: 'HIGH' });
    expect(candidates(floorLevels([salonStep()], { baseOffset: -0.04 }))!.candidates[0]).toMatchObject({ confidence: 'HIGH', rebase: 0 });
  });
  it('a base more than 3 cm above ignores the block whole', () => {
    expect(candidates(floorLevels([salonStep()], { baseOffset: 0.031 }))).toBeUndefined();
    expect(candidates(floorLevels([salonStep()], { baseOffset: 0.03 }))).toBeDefined();
  });
});

describe('free polygon from an obstacle-bounded edge (Rev 3, L1-like, synthetic)', () => {
  const derive = (floor = stubFloor(), objects = [stairsObject(5.285, 0.77, 1.05, 1.53)]) => deriveFloorCandidates(floor, roomInput(lRoom, objects), [], 2.7);
  const first = (floor?: ReturnType<typeof stubFloor>, objects?: ReturnType<typeof stairsObject>[]) => derive(floor, objects).candidates[0]!;

  it('is one drawable polygon: the 4.08 m edge, the hall (north of the stub end) not raised, valid as the server sees it', () => {
    const c = first();
    expect(c).toMatchObject({ drawable: true, proposed: true, shape: 'polygon', elevation: 0.29, confidence: 'MEDIUM', rebase: 0 });
    expect(c.raised).not.toHaveProperty('split');
    expect(c.raised).not.toHaveProperty('holes');
    const ring = c.raised!.polygon!;
    expect(Math.min(...ring.map((p) => p[1]))).toBeGreaterThanOrEqual(1.6 - 1e-9);
    expect(Math.max(...ring.map((p) => p[0]))).toBeLessThanOrEqual(5.81 + 1e-9);
    expect(Math.hypot(c.build!.b[0] - c.build!.a[0], c.build!.b[1] - c.build!.a[1])).toBeCloseTo(4.08, 2);
    expect(ring.every((p) => Math.abs(p[0] * 1000 - Math.round(p[0] * 1000)) < 1e-6 && Math.abs(p[1] * 1000 - Math.round(p[1] * 1000)) < 1e-6)).toBe(true);
    expect(ring.length).toBeLessThanOrEqual(64);
    expect(validateRaisedAreas({ floorPolygon: roundRoom(lRoom), ceilingHeight: 2.7, raisedAreas: [c.raised!] })).toEqual([]);
    const xs = ring.map((p) => p[0]), zs = ring.map((p) => p[1]);
    expect(c.raised).toMatchObject({ x: Math.min(...xs), z: Math.min(...zs), width: Math.round((Math.max(...xs) - Math.min(...xs)) * 1000) / 1000 });
  });

  it('a snapped edge tolerates the measured outline lying 0.4 m beyond it; an unsnapped one does not', () => {
    const overhang = (ring: [number, number][]) => ring.map(([x, z]) => (x === 5.75 || x === 5.5) && z < 3.1 ? [x + 0.7, z] as [number, number] : [x, z] as [number, number]);
    const base = kitchenSide();
    const wide = (snapped: boolean) => stubFloor({}, { polygon: overhang(base.polygon as [number, number][]) }, { snapped });
    expect(first(wide(true))).toMatchObject({ drawable: true, shape: 'polygon' });
    expect(first(wide(false))).toMatchObject({ drawable: false });
  });

  it('a flat room with a wall stub and a stairs box gives nothing', () => {
    const floor = derive(floorLevels([], { boxChecks: [] }));
    expect(floor.candidates).toEqual([]);
    expect(floor.proposal).toBeUndefined();
  });

  it('a perpendicular obstacle face cuts at the same line as a collinear stub', () => {
    const across = first(stubFloor({}, {}, { obstacleFaces: [[[5.0, 1.6], [6.5, 1.6]], null] }));
    expect(across).toMatchObject({ drawable: true, shape: 'polygon' });
    expect(Math.min(...across.raised!.polygon!.map((p) => p[1]))).toBeGreaterThanOrEqual(1.6 - 1e-9);
    expect(across.raised!.polygon).toEqual(first().raised!.polygon);
  });

  it('stays measured only when an end is stopped or observed, too far from its face, or the face is short, oblique or a vetoed box', () => {
    const measured = (c: ReturnType<typeof first>) => expect(c).toMatchObject({ drawable: false, reason: 'shape' });
    measured(first(stubFloor({}, {}, { endKinds: ['stopped', 'wall'] })));
    measured(first(stubFloor({}, {}, { endKinds: ['observed', 'wall'] })));
    measured(first(stubFloor({}, {}, { endKinds: undefined })));
    measured(first(stubFloor({}, {}, { obstacleFaces: [[[5.81, 0], [5.81, 1.4]], null] })));
    measured(first(stubFloor({}, {}, { obstacleFaces: [[[5.81, 1.3], [5.81, 1.6]], null] })));
    measured(first(stubFloor({}, {}, { obstacleFaces: [[[5.0, 1.0], [5.81, 1.6]], null] })));
    // the face belongs to a stairs box the veto removed
    const box = stairsObject(5.285, 0.77, 1.05, 1.53, 0.2);
    const flat = stubFloor({ boxChecks: [{ centre: [5.285, 0.77], observed: 0.9, elevation: 0, height: 0, spread: 0 }] }, {}, { obstacleTypes: ['stairs', null], obstacleFaces: [[[5.81, 0.005], [5.81, 1.535]], null] });
    const verdict = derive(flat, [box]);
    expect(verdict.vetoed).toEqual([0]);
    measured(verdict.candidates[0]!);
  });

  it('observed base floor inside the candidate refuses it; an unexplained sliver along a riser does not', () => {
    measured_(first(stubFloor({ unknown: [] })));
    function measured_(c: ReturnType<typeof first>) { expect(c).toMatchObject({ drawable: false, reason: 'shape' }); }
    expect(first(stubFloor({ unknown: [alcove] }))).toMatchObject({ drawable: false });
    expect(first(stubFloor({ unknown: [tableBite] }))).toMatchObject({ drawable: false });
    expect(first(stubFloor())).toMatchObject({ drawable: true });
  });

  it('a candidate that is not the component holding the measured region is measured only', () => {
    // A U-shaped room: the step edge lies in the left arm, the measured region in the right one.
    const u: [number, number][] = [[0, 0], [6, 0], [6, 4], [4, 4], [4, 2], [2, 2], [2, 4], [0, 4]];
    const right = region([[4, 3], [6, 3], [6, 4], [5, 4], [5, 3.5], [4, 3.5]], 0.3, { area: 1.75, confidence: 'MEDIUM',
      edges: [{ ...edge([0, 3], [2, 3]), endKinds: ['wall', 'wall'] }] });
    const out = deriveFloorCandidates(floorLevels([right]), roomInput(u, []), [], 2.7);
    expect(out.candidates[0]).toMatchObject({ drawable: false, reason: 'shape' });
  });

  it('a vertex that rounds outside a non-orthogonal wall passes the engine validator after the 1 mm inward nudge, with the box recomputed', () => {
    const room = roundRoom([[0, 0], [5, 0], [5, 3], [2.1, 4.237], [0, 4]]);
    const [p, q] = [room[2]!, room[3]!];
    let ring: [number, number][] | null = null;
    for (let t = 0.05; t < 0.95 && !ring; t += 0.0137) {
      const v: [number, number] = [Math.round((p[0] + t * (q[0] - p[0])) * 1000) / 1000, Math.round((p[1] + t * (q[1] - p[1])) * 1000) / 1000];
      const candidate: [number, number][] = [[1, 1], [4, 1], [4, 3.2], v, [1, 3.5]];
      const area = { id: 'r-0', x: 1, z: 1, width: 3, depth: Math.max(...candidate.map((c) => c[1])) - 1, elevation: 0.3, polygon: candidate };
      if (validateRaisedAreas({ floorPolygon: room, ceilingHeight: 2.7, raisedAreas: [area] }).some((i) => i.code === 'RAISED_AREA_OUTSIDE')) ring = candidate;
    }
    expect(ring).not.toBeNull();
    const out = validatedPolygonArea(room, 2.7, ring!, 0.3)!;
    expect(out.issue).toBeUndefined();
    expect(validateRaisedAreas({ floorPolygon: room, ceilingHeight: 2.7, raisedAreas: [out.area] })).toEqual([]);
    const zs = out.polygon.map((v) => v[1]);
    expect(out.area.depth).toBeCloseTo(Math.max(...zs) - Math.min(...zs), 6);
  });

  it('Düzelt: the other side is refused over a stairs box or the stub face, accepted when it holds none; height edits re-validate', () => {
    const tread = stairsObject(6.1, 2.0, 0.34, 1.2, 0.35);
    const c = first(stubFloor(), [stairsObject(5.285, 0.77, 1.05, 1.53), tread]);
    expect(c.drawable).toBe(true);
    const flippedWithTread = polygonStepArea(roomInput(lRoom, [stairsObject(5.285, 0.77, 1.05, 1.53), tread]), c, { status: 'added', flipped: true });
    expect(flippedWithTread).toMatchObject({ reason: 'obstacle' });
    const bare = first();
    const flipped = polygonStepArea(roomInput(), bare, { status: 'added', flipped: true })!;
    expect(flipped.reason).toBeUndefined();
    expect(Math.min(...flipped.area!.polygon!.map((p) => p[0]))).toBeGreaterThanOrEqual(5.81 - 1e-9);
    expect(polygonStepArea(roomInput(), bare, { status: 'added', elevation: 0.95 })!.reason).toBe('headroom');
  });

  describe('Rev 3 review fixes', () => {
    it('a perpendicular face is cut along its own line when the end lies 8 cm off it', () => {
      const c = first(stubFloor({}, {}, { ...stubEdge({ a: [5.81, 1.68] }), obstacleFaces: [[[5.0, 1.6], [6.5, 1.6]], null] }));
      expect(c).toMatchObject({ drawable: true, shape: 'polygon' });
      expect(Math.min(...c.raised!.polygon!.map((p) => p[1]))).toBeCloseTo(1.6, 6);
    });

    it('the keep side is the one the build computed, not the side of the vertex mean (non-convex candidate)', () => {
      const zig: [number, number][] = [];
      for (let k = 0; k <= 20; k++) zig.push([k % 2 ? 0.3 : 0.2, 3.8 - 0.2 * (k / 20)]);
      const candidate: [number, number][] = [[1, 0], [5, 0], [5, 4], [1, 4], [1, 3.8], ...zig, [0.2, 3.6], [1, 3.6]];
      const measured = region([[0.7, 0], [5, 0], [5, 4], [0.7, 4]], 0.3, { area: 17.2, confidence: 'MEDIUM', edges: [] });
      const snapped = { a: [1, 0] as [number, number], b: [1, 10] as [number, number], side: -1 as const };
      const ctx = { floor: floorLevels([]), vetoed: [], objectMeta: [], roomMm: roundRoom([[0, 0], [5, 0], [5, 4], [0, 4]]) };
      const mean = candidate.reduce((n, p) => n + p[0], 0) / candidate.length;
      expect(mean).toBeLessThan(1);
      expect(acceptPolygon(candidate, measured, roomInput([], []), ctx, [], snapped)).toBe(true);
      expect(acceptPolygon(candidate, measured, roomInput([], []), ctx, [], { ...snapped, side: 1 })).toBe(false);
    });

    it('a long thin un-raised strip inside the candidate is refused; furniture-hole noise is not', () => {
      const strip: [number, number][] = [[0.8, 2.9], [1.05, 2.9], [1.05, 5.4], [0.8, 5.4]];
      const base = kitchenSide();
      expect(first(stubFloor({}, { holes: [...base.holes, strip] }))).toMatchObject({ drawable: false, reason: 'shape' });
      expect(first(stubFloor())).toMatchObject({ drawable: true });
    });

    it('a snapped edge also spares base floor within 0.5 m on the raised side; an unsnapped one does not', () => {
      const pulled = kitchenSide().polygon.map(([x, z]) => (x >= 5.5 ? [x - 0.4, z] : [x, z]) as [number, number]);
      expect(first(stubFloor({}, { polygon: pulled }, { snapped: true }))).toMatchObject({ drawable: true, shape: 'polygon' });
      expect(first(stubFloor({}, { polygon: pulled }, { snapped: false }))).toMatchObject({ drawable: false });
    });

    it('never drops a vertex on a room corner, drops other collinear points', () => {
      const room: [number, number][] = [[0, 0], [3, 0], [5, 0], [5, 3], [0, 3]];
      expect(finalizePolygon(room, room)).toHaveLength(5);
      expect(finalizePolygon(room)).toHaveLength(4);
    });

    it('skips the acceptance grid above 200 m2: measured only', () => {
      const big: [number, number][] = [[0, 0], [20, 0], [20, 11], [0, 11]];
      const measured = region(big, 0.3, { area: 220, confidence: 'MEDIUM', edges: [] });
      const ctx = { floor: floorLevels([]), vetoed: [], objectMeta: [], roomMm: roundRoom(big) };
      expect(acceptPolygon(big, measured, roomInput([], []), ctx, [])).toBe(false);
      const ok: [number, number][] = [[0, 0], [12, 0], [12, 6], [0, 6]];
      expect(acceptPolygon(ok, region(ok, 0.3, { area: 72, confidence: 'MEDIUM', edges: [] }), roomInput([], []), { ...ctx, roomMm: roundRoom(ok) }, [])).toBe(true);
    });

    it('a stairs box the region overlaps with its top near the region height is a tread, never the obstacle', () => {
      const face = { obstacleTypes: ['stairs', null] as ['stairs', null], obstacleFaces: [[[5.8, 1.7], [5.8, 2.7]], null] as [[[number, number], [number, number]] | null, null] };
      const edgePatch = { ...face, a: [5.81, 1.65] as [number, number] };
      const tall = first(stubFloor({}, {}, edgePatch), [stairsObject(5.5, 2.2, 0.6, 1.0, 1.63)]);
      expect(tall).toMatchObject({ drawable: true, shape: 'polygon' });
      const tread = first(stubFloor({}, {}, edgePatch), [stairsObject(5.5, 2.2, 0.6, 1.0, 0.35)]);
      expect(tread).toMatchObject({ drawable: false, reason: 'shape' });
    });
  });

  it('home capture never re-bases a polygon below the floor; one area at most is proposed', () => {
    const floor = stubFloor({ baseOffset: -0.08 });
    const out = deriveFloorCandidates(floor, roomInput(), [], 2.7);
    expect(out.proposal).toMatchObject({ shape: 'polygon', rebase: 0.08 });
    const home = withoutRebase(out);
    expect(home.proposal).toBeUndefined();
    expect(home.candidates[0]).toMatchObject({ drawable: false, reason: 'homeRebase' });
    expect(derive().candidates.filter((c) => c.proposed)).toHaveLength(1);
  });
});

/**
 * Cross-language contract (LV-2 extractor <-> LV-3 consumer): `lv2StubBlock.json` is the `architecture` block the PYTHON REFERENCE emits for the synthetic
 * L1-like stub room (lv2_synth case `stub_l1`, 8 mm cell noise, seed 1, `replay.regions_block`); synthetic data only. Regenerate in the LV-2 worktree
 * (feature/lv-next, apps/mobile/scripts/lv1) with a script that does:
 *   case = synth.CASES["stub_l1"](); raw = synth.build_scan(case, synth.Noise(cell_mad_mm=8.0), 1); block, _ = replay.regions_block(raw, False)
 * and writes {source, room: {floorPolygon, ceilingHeight, stairsBoxes}, architecture: block} (indent 1, sorted keys) to this fixture.
 */
describe('the extractor block feeds the consumer unchanged (cross-language contract)', () => {
  const fx = lv2StubBlock as unknown as { room: { floorPolygon: [number, number][]; ceilingHeight: number; stairsBoxes: { x0: number; z0: number; x1: number; z1: number; top: number }[] }; architecture: CaptureResultV2['architecture'] };
  const scan = (): CaptureResultV2 => ({ ...sampleScanV2(), architecture: fx.architecture });
  const objects = fx.room.stairsBoxes.map((b) => stairsObject((b.x0 + b.x1) / 2, (b.z0 + b.z1) / 2, b.x1 - b.x0, b.z1 - b.z0, b.top));

  it('the block is usable and the edge carries per-end arrays', () => {
    const usable = usableFloor(scan());
    expect(usable).not.toBeNull();
    const e = usable!.floor.regions[0]!.edges[0]!;
    expect(e.endKinds).toEqual(['obstacle', 'wall']);
    expect(e.obstacleFaces).toEqual([[[4.4, 0], [4.4, 0.8]], null]);
    expect(e.obstacleTypes).toEqual(['wall', null]);
    expect(e).not.toHaveProperty('obstacleFace');
  });

  it('gives a drawable polygon: the 4.08 m edge, the hall north of the stub not raised', () => {
    const { floor } = usableFloor(scan())!;
    const c = deriveFloorCandidates(floor, roomInput(fx.room.floorPolygon, objects), [], fx.room.ceilingHeight).candidates[0]!;
    expect(c).toMatchObject({ drawable: true, shape: 'polygon', proposed: true });
    expect(Math.hypot(c.build!.b[0] - c.build!.a[0], c.build!.b[1] - c.build!.a[1])).toBeCloseTo(4.08, 2);
    const ring = c.raised!.polygon!;
    expect(Math.min(...ring.map((p) => p[1]))).toBeGreaterThanOrEqual(0.8 - 1e-6);
  });

  it('a malformed per-end array ignores the block whole; absent arrays mean no obstacles', () => {
    const clone = () => JSON.parse(JSON.stringify(fx.architecture)) as NonNullable<CaptureResultV2['architecture']>;
    const bad = clone();
    (bad.floor!.regions[0]!.edges[0]! as { obstacleTypes: unknown }).obstacleTypes = 'wall';
    expect(usableFloor({ ...sampleScanV2(), architecture: bad })).toBeNull();
    const none = clone();
    delete none.floor!.regions[0]!.edges[0]!.obstacleFaces;
    delete none.floor!.regions[0]!.edges[0]!.obstacleTypes;
    const { floor } = usableFloor({ ...sampleScanV2(), architecture: none })!;
    expect(deriveFloorCandidates(floor, roomInput(fx.room.floorPolygon, objects), [], 2.7).candidates[0]).toMatchObject({ drawable: false });
  });
});
