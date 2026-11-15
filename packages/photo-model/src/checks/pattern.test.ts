import { describe, expect, it } from 'vitest';
import { buildPhotoModelGlb } from '../build.js';
import { ALL_ON, RICH_DRAFT, fronted, striped } from '../fixtures.testutil.js';
import { decodePhoto } from '../photos.js';
import { SWATCH_TILE_PX, swatchTileDecoded, type SwatchTiling } from '../swatch.js';
import { BLUEPRINT_EXAMPLE_SIZE } from '@keyif/scene-engine/blueprint';
import { picture, productWrap, stripes } from './checks.testutil.js';
import {
  DIRECTION_MIN_COHERENCE,
  DIRECTION_TOLERANCE_DEG,
  PERIOD_REPEATS_LEAST,
  PERIOD_TOLERANCE,
  REPEAT_ROUNDING,
  REPEAT_TOLERANCE,
  SEAM_STEP_LEAST,
  SEAM_TIMES_PATCH_MOST,
  checkPattern,
  directionApart,
  directionOf,
  glbSwatchTiles,
  mirrorMatch,
  periodOf,
  seamOf,
  swatchPatchGrey,
  tileGrey,
  withoutSlowLight,
  type GreyImage,
} from './pattern.js';

const RECT = [0.1, 0.1, 0.9, 0.9] as const;
/** A raster of `SWATCH_TILE_PX` a side from a function of the pixel. */
const raster = (f: (x: number, y: number) => number, side = SWATCH_TILE_PX): GreyImage => {
  const data = new Float32Array(side * side);
  for (let y = 0; y < side; y++) for (let x = 0; x < side; x++) data[y * side + x] = f(x, y);
  return { data, width: side, height: side };
};
/** Even noise between 100 and 160 (mulberry32). */
const noise = (seed = 7) => {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return 100 + (60 * ((t ^ (t >>> 14)) >>> 0)) / 4294967296;
  };
};
/** The check on a tile the build's own code cuts from a picture: the patch as the build reads it, the tile as it makes it. */
async function cut(f: (x: number, y: number) => number, tiling: SwatchTiling, quarterTurn = false) {
  const photo = await decodePhoto(await picture(f));
  const patch = (await swatchPatchGrey(photo, RECT, 0.4))!;
  const tile = (await swatchTileDecoded(photo, RECT, 0.4, quarterTurn, '#998877', tiling))!;
  return checkPattern({ patch: patch.patch, tile: await tileGrey(tile.jpeg), quarterTurn, squareWidth: patch.squareWidth, repeat: tile.repeat });
}

describe('pattern: reading a direction and a period from pixels', () => {
  it('reads the direction lines run in, and how much of the pattern runs that way', () => {
    for (const deg of [0, 30, 90, 135]) {
      const read = directionOf(raster(stripes(deg, 20)));
      expect(directionApart(read.deg, deg)).toBeLessThan(0.5);
      expect(read.coherence).toBeGreaterThan(0.95);
    }
    const any = noise();
    expect(directionOf(raster(() => any())).coherence).toBeLessThan(0.1);
    expect(directionOf(raster(() => 150))).toEqual({ deg: 0, coherence: 0 });
    // A weave that runs both ways alike has no one direction.
    expect(directionOf(raster((x, y) => 128 + 30 * Math.sin(x / 2.5) + 30 * Math.sin(y / 2.5))).coherence).toBeLessThan(0.05);
    expect([directionApart(10, 170), directionApart(0, 90), directionApart(45, 45)]).toEqual([20, 90, 0]);
  });

  it('takes slow light out before it looks: stripes under a light that falls off keep their direction', () => {
    const lit = raster((x, y) => stripes(60, 20)(x, y) * (0.5 + x / SWATCH_TILE_PX));
    const read = directionOf(withoutSlowLight(lit));
    expect(directionApart(read.deg, 60)).toBeLessThan(1);
    expect(read.coherence).toBeGreaterThan(0.9);
  });

  it('reads the period across the lines, and none where there is none', () => {
    expect(periodOf(raster(stripes(90, 20)), 90)).toBeCloseTo(20, 0);
    expect(periodOf(raster(stripes(30, 28)), 30)).toBeCloseTo(28, 0);
    const any = noise();
    expect(periodOf(raster(() => any()), 90)).toBeNull();
    expect(periodOf(raster(() => 150), 0)).toBeNull();
    // Fewer than six repeats across the image: too few to read a period from (42 px is the longest in 256).
    expect(PERIOD_REPEATS_LEAST).toBe(6);
    expect(periodOf(raster(stripes(90, 40)), 90)).toBeCloseTo(40, 0);
    expect(periodOf(raster(stripes(90, 48)), 90)).toBeNull();
    expect(periodOf(raster(stripes(90, 80)), 90)).toBeNull();
  });

  it('knows a tile made of mirror images from its own symmetry', () => {
    const slanted = raster(stripes(30, 20));
    expect(Math.abs(mirrorMatch(slanted).flop)).toBeLessThan(0.2);
    const mirrored = raster((x, y) => stripes(30, 20)(x < 128 ? x : 255 - x, y < 128 ? y : 255 - y));
    expect(mirrorMatch(mirrored)).toEqual({ flop: expect.closeTo(1, 6), flip: expect.closeTo(1, 6) });
    expect(mirrorMatch(raster(() => 150))).toEqual({ flop: 0, flip: 0 });
  });
});

describe('PATTERN_DIRECTION', () => {
  it('the mirrored tile of a slanted pattern fails; the wrapped tile of the same patch passes', async () => {
    for (const deg of [30, 45, 100, 135]) {
      const wrapped = await cut(stripes(deg, 20), 'wrap');
      expect(wrapped.direction.outcome).toBe('KEPT');
      expect(wrapped.direction.worstDeg).toBeLessThan(3);
      const mirrored = await cut(stripes(deg, 20), 'mirror');
      expect(mirrored.direction.outcome).toBe('MIRRORED');
      // Two of its quarters run the other way: the angle between them and the patch is twice the slant.
      expect(mirrored.direction.worstDeg).toBeCloseTo(2 * Math.min(directionApart(deg, 0), directionApart(deg, 90)), 0);
      expect(mirrored.direction.tileMirror[0]).toBeGreaterThan(0.95);
      expect(Math.abs(mirrored.direction.patchMirror[0])).toBeLessThan(0.6);
    }
  });

  it('follows a quarter turn the draft asked for, and still fails the mirrored tile', async () => {
    const turned = await cut(stripes(30, 20), 'wrap', true);
    expect(turned.direction).toMatchObject({ outcome: 'KEPT', expectedDeg: expect.closeTo(120, 0) });
    expect((await cut(stripes(30, 20), 'mirror', true)).direction.outcome).toBe('MIRRORED');
  });

  it('a patch with no direction has nothing to check: plain cloth, noise and an even weave never fail when wrapped', async () => {
    const any = noise();
    for (const f of [() => 150, () => any(), (x: number, y: number) => 128 + 30 * Math.sin(x / 2.5) + 30 * Math.sin(y / 2.5)]) {
      const read = await cut(f, 'wrap');
      expect(read.direction.outcome).toBe('NO_DIRECTION');
      expect(read.direction.patchCoherence).toBeLessThan(DIRECTION_MIN_COHERENCE);
      expect(read.scale).toMatchObject({ outcome: 'KEPT', patchPeriodMm: null });
    }
    // A plain patch stays plain however it is tiled; noise made into mirror images is a mirrored tile and says so.
    expect((await cut(() => 150, 'mirror')).direction.outcome).toBe('NO_DIRECTION');
    const other = noise(11);
    expect((await cut(() => other(), 'mirror')).direction.outcome).toBe('MIRRORED');
  });

  it('upright or level stripes, wrapped at any phase and period, are never taken for a mirrored tile', async () => {
    for (const period of [9, 14, 20, 33]) {
      for (const shift of [0, 3, 7, 11]) {
        for (const deg of [0, 90]) {
          const read = await cut((x, y) => stripes(deg, period)(x + shift, y + shift), 'wrap');
          expect(read.direction.outcome).toBe('KEPT');
        }
      }
    }
  });

  it('holds its tolerance at the boundary: 14 degrees off is kept, 16 is turned', () => {
    expect(DIRECTION_TOLERANCE_DEG).toBe(15);
    const patch = raster(stripes(100, 20));
    const against = (deg: number) => checkPattern({ patch, tile: raster(stripes(deg, 20)), quarterTurn: false, squareWidth: 0.4, repeat: 0.4 }).direction;
    expect(against(114)).toMatchObject({ outcome: 'KEPT', worstDeg: expect.closeTo(14, 0) });
    expect(against(116)).toMatchObject({ outcome: 'TURNED', worstDeg: expect.closeTo(16, 0) });
    expect(against(86)).toMatchObject({ outcome: 'KEPT' });
    expect(against(84)).toMatchObject({ outcome: 'TURNED' });
    // The same tile is right when the draft asked for a quarter turn.
    expect(checkPattern({ patch, tile: raster(stripes(10, 20)), quarterTurn: true, squareWidth: 0.4, repeat: 0.4 }).direction.outcome).toBe('KEPT');
  });

  it('cannot tell when the patch runs two ways, or when a quarter of the tile is too faint; a direction from nowhere is a fault', () => {
    const patch = raster(stripes(100, 20));
    const two = raster((x, y) => (x < 128 ? stripes(30, 20)(x, y) : stripes(120, 20)(x, y)));
    expect(checkPattern({ patch: two, tile: two, quarterTurn: false, squareWidth: 0.4, repeat: 0.4 }).direction.outcome).toBe('MIXED');
    const any = noise();
    const faint = raster((x, y) => (x < 128 && y < 128 ? any() : stripes(100, 20)(x, y)));
    expect(checkPattern({ patch, tile: faint, quarterTurn: false, squareWidth: 0.4, repeat: 0.4 }).direction.outcome).toBe('FAINT');
    const speckle = noise(3);
    expect(checkPattern({ patch: raster(() => speckle()), tile: patch, quarterTurn: false, squareWidth: 0.4, repeat: 0.4 }).direction.outcome).toBe('INVENTED');
  });
});

describe('PATTERN_SCALE', () => {
  it('passes a tile whose repeat is the stated width and whose pattern keeps its period', async () => {
    // 400 px of picture, 320 of them in the patch, stated as 400 mm: stripes 20 px apart are 25 mm apart.
    const wrapped = await cut(stripes(90, 20), 'wrap');
    expect(wrapped.scale).toEqual({ outcome: 'KEPT', repeatMm: 400, expectedRepeatMm: 400, patchPeriodMm: expect.closeTo(25, 0), tilePeriodMm: expect.closeTo(25, 0) });
    // A tile of mirror images holds the patch twice across: its repeat is twice the width, its scale the same.
    expect((await cut(stripes(90, 20), 'mirror')).scale).toMatchObject({ outcome: 'KEPT', repeatMm: 800, expectedRepeatMm: 800, tilePeriodMm: expect.closeTo(25, 0) });
  });

  it('fails a repeat that is not the stated width, to the rounding', () => {
    expect([REPEAT_TOLERANCE, REPEAT_ROUNDING, PERIOD_TOLERANCE]).toEqual([0.01, 0.0006, 0.15]);
    const patch = raster(stripes(90, 20));
    const at = (repeat: number) => checkPattern({ patch, tile: patch, quarterTurn: false, squareWidth: 0.4, repeat }).scale.outcome;
    // 400 mm stated: 1 % and half a millimetre either way is rounding.
    expect([at(0.4), at(0.4045), at(0.3955)]).toEqual(['KEPT', 'KEPT', 'KEPT']);
    expect([at(0.405), at(0.395), at(0.8), at(0.2)]).toEqual(['REPEAT_DIFFERS', 'REPEAT_DIFFERS', 'REPEAT_DIFFERS', 'REPEAT_DIFFERS']);
  });

  it('fails a pattern whose period on the product changed between patch and tile, at 15 %', () => {
    const patch = raster(stripes(90, 20));
    const against = (period: number) => checkPattern({ patch, tile: raster(stripes(90, period)), quarterTurn: false, squareWidth: 0.4, repeat: 0.4 }).scale;
    expect(against(22)).toMatchObject({ outcome: 'KEPT', patchPeriodMm: expect.closeTo(31.3, 0), tilePeriodMm: expect.closeTo(34.4, 0) });
    expect(against(24).outcome).toBe('PERIOD_DIFFERS');
    expect(against(16).outcome).toBe('PERIOD_DIFFERS');
    expect(against(18).outcome).toBe('KEPT');
  });

  it('cannot read a period where the pattern has none, and then holds only the repeat', () => {
    const any = noise();
    const speckle = raster(() => any());
    expect(checkPattern({ patch: speckle, tile: speckle, quarterTurn: false, squareWidth: 0.2, repeat: 0.2 }).scale).toEqual({ outcome: 'KEPT', repeatMm: 200, expectedRepeatMm: 200, patchPeriodMm: null, tilePeriodMm: null });
    expect(checkPattern({ patch: speckle, tile: speckle, quarterTurn: false, squareWidth: 0.2, repeat: 0.3 }).scale.outcome).toBe('REPEAT_DIFFERS');
  });
});

describe('PATTERN_SEAM', () => {
  /** Soft blobs of many sizes: a pattern with no line in it anywhere, like a mottled cloth. */
  const mottled = () => {
    const any = noise(5);
    const blobs = Array.from({ length: 60 }, () => [((any() - 100) / 60) * 400, ((any() - 100) / 60) * 400, 12 + ((any() - 100) / 60) * 25, ((any() - 100) / 60) * 80 - 40]);
    return (x: number, y: number) => 128 + blobs.reduce((sum, b) => sum + b[3]! * Math.exp(-((x - b[0]!) ** 2 + (y - b[1]!) ** 2) / (2 * b[2]! ** 2)), 0);
  };

  it('the tile the build makes now has no seam; made as it was until 2026-11-15, it has one', async () => {
    expect([SEAM_TIMES_PATCH_MOST, SEAM_STEP_LEAST]).toEqual([2, 3]);
    for (const [f, least] of [[stripes(90, 33), 5], [stripes(30, 20), 2.5], [mottled(), 10]] as const) {
      const photo = await decodePhoto(await picture(f));
      const patch = (await swatchPatchGrey(photo, RECT, 0.4))!;
      for (const quarterTurn of [false, true]) {
        const tile = (await swatchTileDecoded(photo, RECT, 0.4, quarterTurn, '#998877', 'wrap'))!;
        const now = checkPattern({ patch: patch.patch, tile: await tileGrey(tile.jpeg), quarterTurn, squareWidth: patch.squareWidth, repeat: tile.repeat }).seam;
        expect(now.outcome).toBe('NONE');
        expect(now.timesPatch).toBeLessThan(1.5);
      }
      // The old way: one fade both ways at once. Near the tile's edges the shifted copy shows whole, seam and all.
      const before = checkPattern({ patch: patch.patch, tile: productWrap(patch.patch), quarterTurn: false, squareWidth: patch.squareWidth, repeat: patch.squareWidth }).seam;
      expect(before.outcome).toBe('SEAM');
      expect(before.timesPatch).toBeGreaterThan(least);
      expect(['MID_UPRIGHT', 'MID_LEVEL']).toContain(before.line);
    }
  });

  it('a tile of mirror images has no seam (its fault is another), and a pattern\'s own hard edges are not one', async () => {
    const mirrored = await cut(stripes(30, 20), 'mirror');
    expect(mirrored.seam).toMatchObject({ outcome: 'NONE' });
    expect(mirrored.seam.ratio).toBeLessThan(0.5);
    // Hard-edged stripes: the step across a stripe's edge is many times its neighbours', in the patch as in the tile.
    const hard = (x: number) => (Math.floor(x / 10) % 2 ? 170 : 90);
    const read = await cut(hard, 'wrap');
    expect(read.seam.outcome).toBe('NONE');
    expect(read.seam.patchRatio).toBeGreaterThan(3);
  });

  it('holds its two limits at the boundary: twice the patch, and three grey levels', () => {
    // A flat grey with fine noise, and a step of `by` grey levels down the middle of the tile.
    const any = noise(9);
    const base = raster(() => 128 + (any() - 130) / 60);
    const stepped = (by: number) => raster((x, y) => base.data[y * SWATCH_TILE_PX + x]! + (x < 128 ? 0 : by));
    const natural = seamOf(base, 'ALL').ratio;
    expect(natural).toBeLessThan(2);
    const at = (by: number) => checkPattern({ patch: base, tile: stepped(by), quarterTurn: false, squareWidth: 0.4, repeat: 0.4 }).seam;
    // The noise's own steps are a third of a grey level: a step of 2.5 is many times them, but under three levels.
    expect(at(2.5)).toMatchObject({ outcome: 'NONE', line: 'MID_UPRIGHT' });
    expect(at(2.5).timesPatch).toBeGreaterThan(SEAM_TIMES_PATCH_MOST);
    expect(at(3.6)).toMatchObject({ outcome: 'SEAM', line: 'MID_UPRIGHT' });
    // A step no harder than twice what the pattern does anywhere is the pattern's.
    const loud = raster(() => 100 + (any() - 100));
    const within = checkPattern({ patch: loud, tile: raster((x, y) => loud.data[y * SWATCH_TILE_PX + x]! + (x < 128 ? 0 : 12)), quarterTurn: false, squareWidth: 0.4, repeat: 0.4 }).seam;
    expect(within.outcome).toBe('NONE');
    expect(within.timesPatch).toBeLessThan(SEAM_TIMES_PATCH_MOST);
  });

  it('has nothing to find in a plain tile', async () => {
    expect((await cut(() => 150, 'wrap')).seam).toMatchObject({ outcome: 'NONE', ratio: 0, patchRatio: 0 });
  });
});

describe('the tile as it is in the model', () => {
  it('is read out of the GLB by its material, and is the tile the build made', async () => {
    const photos = [await striped(), await fronted()];
    const output = await buildPhotoModelGlb(RICH_DRAFT, BLUEPRINT_EXAMPLE_SIZE, photos, ALL_ON);
    const tiles = glbSwatchTiles(output.glb!);
    const used = output.report.swatches.filter((s) => s.outcome === 'used').map((s) => output.blueprint!.materials.findIndex((m) => m.id === s.material));
    expect(used.length).toBeGreaterThanOrEqual(2);
    for (const index of used) {
      const tile = await tileGrey(tiles.get(index)!);
      expect([tile.width, tile.height]).toEqual([SWATCH_TILE_PX, SWATCH_TILE_PX]);
    }
    expect(glbSwatchTiles(new Uint8Array(8)).size).toBe(0);
  });
});
