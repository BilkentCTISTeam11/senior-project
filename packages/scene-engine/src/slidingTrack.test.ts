import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  POCKET_MIN_WALL_DEPTH,
  POCKET_PULL_KEEP,
  SLIDE_RUN_MARGIN,
  slideRunBeyond,
  slideStackSpace,
  SURFACE_RAIL_TOP,
} from './slidingDoors';
import {
  barnRailBoxes,
  barnRailSpan,
  barnRailTop,
  openGlazedShare,
  SLIDE_REFERENCE_WALL_THICKNESS,
  SLIDING_TRACK,
  slideTravel,
  SURFACE_FACE_Z,
  SURFACE_GROUP_Z,
} from './slidingTrack';

// CV2-16g1b-1b-render: the rail and travel numbers of spec rev 2 sections 2.1, 2.5 and 9.1.
describe('slideTravel (spec 2.1, 9.9)', () => {
  it('SURFACE (W + C) / 2, POCKET W - 0.04, IN_FRAME W / 2', () => {
    expect(slideTravel('SURFACE', 1.0, 0.9)).toBeCloseTo(0.95);
    expect(slideTravel('SURFACE', 1.1, 1.0)).toBeCloseTo(1.05);
    expect(slideTravel('POCKET', 0.9, 0.9)).toBeCloseTo(0.9 - POCKET_PULL_KEEP);
    expect(slideTravel('IN_FRAME', 1.8, 1.8)).toBeCloseTo(0.9);
  });
});

describe('barn rail (spec 2.5, 9.1)', () => {
  const input = { holeWidth: 0.9, outerWidth: 1.0, outerHeight: 2.2, slideDepth: 0.095 };

  it('runs from -(C/2 + W + 0.02) to +(W/2 + 0.02) for stack-left (rev 2: C and W are not swapped)', () => {
    expect(SLIDING_TRACK.overshoot).toBe(0.02);
    expect(barnRailSpan(0.9, 1.0)).toEqual({ minX: -(0.45 + 1.0 + 0.02), maxX: 0.5 + 0.02 });
    // C != W tells the two apart: swapping them would give -(W/2 + C + 0.02).
    expect(barnRailSpan(0.8, 1.0).minX).toBeCloseTo(-1.42);
    expect(barnRailSpan(0.8, 1.0).minX).not.toBeCloseTo(-(0.5 + 0.8 + 0.02));
  });

  it('never reaches past the free run effectiveFit keeps (W + 0.02) beside the hole: a barn in a corner at the minimum run stays in its wall', () => {
    expect(SLIDING_TRACK.overshoot).toBeLessThanOrEqual(SLIDE_RUN_MARGIN);
    // The end stop sits inside the bar's end, so it is within the overshoot too.
    expect(SLIDING_TRACK.endStopWidth).toBeLessThanOrEqual(SLIDING_TRACK.overshoot);
    for (const [C, W] of [[0.8, 0.9], [0.9, 1.0], [1.0, 1.1]] as const) {
      // A hole whose stack-left run is exactly W + 0.02: the minimum `slideStackSpace` accepts.
      const hole = { offset: W + SLIDE_RUN_MARGIN, width: C };
      expect(slideRunBeyond('LEFT', hole, 10, [])).toBeCloseTo(W + SLIDE_RUN_MARGIN);
      expect(slideStackSpace('LEFT', hole, W, 10, [])).toBe(true);
      // Hole centre along the wall, then the rail's left end and the stop's left edge in wall coordinates: both at or after the corner (0).
      const centre = hole.offset + C / 2;
      const boxes = barnRailBoxes({ holeWidth: C, outerWidth: W, outerHeight: 2.2, slideDepth: 0.095 });
      for (const box of boxes) expect(centre + box.center[0] - box.size[0] / 2).toBeGreaterThanOrEqual(-1e-9);
    }
  });

  it('holds the shut and the open leaf with the overshoot to spare on both ends', () => {
    const { minX, maxX } = barnRailSpan(0.9, 1.0);
    const travel = slideTravel('SURFACE', 1.0, 0.9);
    expect(-0.5 - travel).toBeCloseTo(minX + SLIDING_TRACK.overshoot);
    expect(0.5).toBeCloseTo(maxX - SLIDING_TRACK.overshoot);
  });

  it('the bar top is outer.height + 0.008 and its underside is outer.height (hangers stop there)', () => {
    expect(barnRailTop(2.2)).toBeCloseTo(2.208);
    expect(SLIDING_TRACK.barThickness).toBe(SURFACE_RAIL_TOP);
    const bar = barnRailBoxes(input).find((b) => b.name === 'rail-bar')!;
    expect(bar.center[1] + bar.size[1] / 2).toBeCloseTo(2.208);
    expect(bar.center[1] - bar.size[1] / 2).toBeCloseTo(2.2);
    expect(bar.size[0]).toBeCloseTo(0.52 + 1.47);
    expect(bar.center[0]).toBeCloseTo((-1.47 + 0.52) / 2);
  });

  it('the bar front is the wall face + slide_depth; two standoffs reach back to the wall face', () => {
    const boxes = barnRailBoxes(input);
    const bar = boxes.find((b) => b.name === 'rail-bar')!;
    expect(SURFACE_FACE_Z).toBeCloseTo(0.05);
    expect(bar.center[2] + bar.size[2] / 2).toBeCloseTo(SURFACE_FACE_Z + 0.095);
    const standoffs = boxes.filter((b) => b.name === 'rail-standoff');
    expect(standoffs).toHaveLength(2);
    for (const s of standoffs) {
      expect(s.center[2] - s.size[2] / 2).toBeCloseTo(SURFACE_FACE_Z);
      expect(s.center[2] + s.size[2] / 2).toBeCloseTo(bar.center[2] - bar.size[2] / 2);
    }
    expect(boxes.filter((b) => b.name === 'rail-stop')).toHaveLength(2);
  });

  it('a slide_depth too shallow for a standoff drops them, keeps the bar', () => {
    const boxes = barnRailBoxes({ ...input, slideDepth: 0.03 });
    expect(boxes.filter((b) => b.name === 'rail-standoff')).toHaveLength(0);
    expect(boxes.filter((b) => b.name === 'rail-bar')).toHaveLength(1);
  });

  it('a SURFACE group stands 0.05 behind the face whatever the wall thickness (spec 9.2)', () => {
    expect(SURFACE_GROUP_Z).toBeCloseTo(-0.05);
  });
});

// G1b-2: `tools/catalog-cv216/blender/params-16g-g1b.json` carries the rail constants under `slidingTrack` (read by the generator's engine-rail dummy and by
// the Python tests that the hanger tops stop at the bar underside) and the sliding numbers under `slide`; both are pinned here.
describe('params-16g-g1b.json drift', () => {
  const params = JSON.parse(
    readFileSync(resolve(__dirname, '../../../tools/catalog-cv216/blender/params-16g-g1b.json'), 'utf8'),
  );
  it('slidingTrack in params-16g-g1b.json equals the engine constants', () => {
    expect(params.slidingTrack).toEqual(SLIDING_TRACK);
  });
  it('slide constants equal slidingDoors.ts (run margin, pull keep, reference wall, rail top)', () => {
    expect(params.slide.runMargin).toBe(SLIDE_RUN_MARGIN);
    expect(params.slide.pocketPullKeep).toBe(POCKET_PULL_KEEP);
    expect(params.slide.referenceWallThickness).toBe(SLIDE_REFERENCE_WALL_THICKNESS);
    expect(params.slide.pocketWallThickness).toBe(POCKET_MIN_WALL_DEPTH);
    expect(params.slidingTrack.barThickness).toBe(SURFACE_RAIL_TOP);
    expect(params.slidingTrack.overshoot).toBe(SLIDE_RUN_MARGIN);
  });
  it('the 21 products: outer, hole and travel of every barn / pocket / sürme size agree with slideTravel', () => {
    type Asset = { assetId: string; type: 'barn' | 'cep' | 'surme'; width: number; height: number };
    const assets = params.assets as Asset[];
    expect(assets).toHaveLength(21);
    const barn = params.geometry.barn;
    const mode = { barn: 'SURFACE', cep: 'POCKET', surme: 'IN_FRAME' } as const;
    for (const a of assets) {
      const outerWidth = a.type === 'barn' ? a.width + 2 * barn.overlap : a.width;
      // the generator's measured travel (receipts) uses the same rule; a SURFACE leaf stands (W + C) / 2 from where it clears the hole
      const travel = slideTravel(mode[a.type], outerWidth, a.width);
      if (a.type === 'barn') expect(travel).toBeCloseTo(a.width + barn.overlap);
      if (a.type === 'cep') expect(travel).toBeCloseTo(a.width - POCKET_PULL_KEEP);
      if (a.type === 'surme') expect(travel).toBeCloseTo(a.width / 2);
    }
    // the rail span never reaches past the stack-space margin of the widest barn
    for (const a of assets.filter((x) => x.type === 'barn')) {
      const span = barnRailSpan(a.width, a.width + 2 * barn.overlap);
      expect(span.minX).toBeCloseTo(-(a.width / 2 + a.width + 2 * barn.overlap + SLIDING_TRACK.overshoot));
    }
  });
});

describe('openGlazedShare (an open sürme)', () => {
  it('is shut * (1 - cleared) + cleared with cleared = travel / width', () => {
    // A 1.8 m sürme, travel 0.9: half the opening is cleared.
    expect(openGlazedShare(0.8, 0.9, 1.8)).toBeCloseTo(0.8 * 0.5 + 0.5);
    expect(openGlazedShare(0, 0.9, 1.8)).toBeCloseTo(0.5);
    expect(openGlazedShare(1, 0.9, 1.8)).toBeCloseTo(1);
  });
  it('never lowers the fill: open >= shut for every share and travel, and clamps its inputs', () => {
    for (const shut of [0, 0.05, 0.3, 0.8, 1])
      for (const travel of [0, 0.4, 0.9, 1.8, 5]) expect(openGlazedShare(shut, travel, 1.8)).toBeGreaterThanOrEqual(shut - 1e-12);
    expect(openGlazedShare(0.8, 5, 1.8)).toBe(1);
    expect(openGlazedShare(0.8, -1, 1.8)).toBeCloseTo(0.8);
    expect(openGlazedShare(0.8, 0.9, 0)).toBeCloseTo(0.8);
  });
});
