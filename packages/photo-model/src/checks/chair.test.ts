/**
 * The owner's Corta chair, end to end: the draft he accepted (v9, the frame round `corta-frame-6`) built with the
 * product's own photos, and every check of this package run on what was built. The product folder and the spike's
 * files are not in the repository (they hold the owner's photos): without them the test is skipped, and says so.
 *
 * What this test holds the checks to is what they said on 2026-11-15; see the report of OC-10a part 6. A check that
 * starts to fail here is either a new fault in the builder or a wrong check: find out which before touching a number.
 */
// The package's source reads no file (it is given bytes); this test reads the owner's product folder, as `measure.ts` does.
// eslint-disable-next-line no-restricted-imports
import { existsSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { buildPhotoModelGlb } from '../build.js';
import { decodePhoto } from '../photos.js';
import { swatchTileDecoded } from '../swatch.js';
import type { SizeComparisonInput } from './flags.js';
import { productWrap } from './checks.testutil.js';
import { checkPattern, swatchPatchGrey, tileGrey } from './pattern.js';
import type { ConnectionEndInput } from './table.js';
import { checkPhotoModelVersion } from './version.js';

const DATA = process.env.CAPTURE_SPIKE_DATA ?? '/Users/ulasctmac/projects/capture-spike-data';
const PRODUCT = `${DATA}/owner-corta-sandalye`;
const RUN = `${DATA}/_spike/corta-frame-6/owner-corta-sandalye/claude-opus-5-5`;
const present = existsSync(`${PRODUCT}/spec.json`) && existsSync(`${RUN}/round-0/draft.json`);
if (!present) console.warn(`SKIPPED: the owner's chair is not at ${PRODUCT} (set CAPTURE_SPIKE_DATA to the folder that holds owner-corta-sandalye and _spike). The checks were not run on a real product.`);

const json = <T>(path: string): T => JSON.parse(readFileSync(path, 'utf8')) as T;
/** The CLI's limit for its prepared photos (`PREPARED_PHOTO_PIXELS` in the worker). */
const PREPARED_PHOTO_PIXELS = 2576 * 2576;

describe.skipIf(!present)('the owner\'s accepted chair (v9), end to end', () => {
  it('builds as it was accepted and says what every check finds', async () => {
    const spec = json<{ width: number; depth: number; height: number }>(`${PRODUCT}/spec.json`);
    const size = { width: spec.width, depth: spec.depth, height: spec.height };
    const photos = json<{ file: string }[]>(`${PRODUCT}/prepared/index.json`).map((entry) => readFileSync(`${PRODUCT}/prepared/${entry.file}`));
    const draft = json<unknown>(`${RUN}/round-0/draft.json`);
    const output = await buildPhotoModelGlb(draft, size, photos, { colour: 'stated', frontPhoto: true, swatch: true, maxPhotoPixels: PREPARED_PHOTO_PIXELS });
    // The build is the accepted one: the same report as the spike stored for it (its `bytes` are those of the
    // normalised file the worker wrote, so they are not compared).
    const stored = json<{ triangles: number; issues: unknown[]; validation: { code: string }[]; swatches: unknown[]; colours: unknown[] }>(`${RUN}/round-0/build.json`);
    expect(output.report).toMatchObject({ ok: true, triangles: stored.triangles, issues: stored.issues, swatches: stored.swatches, colours: stored.colours });

    // What the other steps of that run measured, as they stored it: the scan and the frame's connections.
    const measure = json<{ size: SizeComparisonInput; alignment: { trusted: boolean }; feet: unknown[]; landmarksUsable?: boolean; landmarksBlockedBy?: never[] }>(`${RUN}/scan/scan-measure.json`);
    const connections = json<{ connections: { ends: ConnectionEndInput[] } }>(`${RUN}/round-0/frame-build.json`).connections;
    const checks = await checkPhotoModelVersion({
      output,
      size,
      photos,
      maxPhotoPixels: PREPARED_PHOTO_PIXELS,
      // This measure was stored before `landmarksUsable` existed; the run built its frame on the scan's landmarks with a trusted turn.
      scan: { size: measure.size, landmarksUsable: measure.landmarksUsable ?? measure.alignment.trusted, landmarksBlockedBy: measure.landmarksBlockedBy ?? [], feet: measure.feet.length },
      framePresent: true,
      connections,
      validation: stored.validation,
    });
    const { table, results } = checks;
    console.info(['', 'CHECK TABLE of the accepted chair (code, level, independent, calibrated, detail):', ...table.rows.map((row) => `  ${row.code} | ${row.level} | ${row.independent} | ${row.calibrated ? 'calibrated' : 'not calibrated'} | ${JSON.stringify(row.detail)}`), `  band ${table.band}; unchecked layers: ${table.uncheckedLayers.join(', ')}; ${JSON.stringify(table.counts)}`, ''].join('\n'));

    // Size: the scan agrees with the declared size.
    expect(results.size.outcome).toBe('MATCH');
    // Structure: nothing passes through anything, and every part is held.
    expect(results.intersect).toMatchObject({ count: 0, pairs: [] });
    expect(results.intersect!.measured).toBeGreaterThan(50);
    expect(results.floats).toMatchObject({ count: 0, floating: [] });
    // The cushion is the one body that only lies on another. It touches the cords at its low front edge and stands
    // off them by up to 15 mm elsewhere: inside the builder's own 30 mm, not a perfect rest (see the report).
    expect(results.floats!.lying).toEqual([{ parts: ['cushion_rim', 'cushion'], on: 'seat_cords', offMm: expect.any(Number), hoverMm: expect.any(Number) }]);
    expect(results.floats!.lying[0]!.hoverMm).toBeGreaterThan(5);
    expect(results.floats!.lying[0]!.hoverMm).toBeLessThan(30);
    // Frame: every end touches something and the scan measured it.
    expect(table.rows.find((row) => row.code === 'FRAME_END_LOOSE')).toMatchObject({ level: 'OK', detail: { ends: 12, count: 0 } });
    expect(results.frame.outcome).toBe('MEASURED');
    // Materials. The rope's tile keeps the slant of the braid; the linen has no one direction to hold a tile to.
    expect(results.patterns.map((pattern) => [pattern.material, pattern.direction?.outcome, pattern.scale?.outcome])).toEqual([['rope', 'KEPT', 'KEPT'], ['cushion', expect.stringMatching(/^(NO_DIRECTION|MIXED)$/), 'KEPT']]);
    expect(results.patterns.every((pattern) => Math.max(...pattern.direction!.tileMirror.map(Math.abs)) < 0.5)).toBe(true);
    // No tile has a seam (the rope's had one until `wrapTile` was made to fade one direction after the other).
    expect(results.patterns.map((pattern) => [pattern.seam!.outcome, pattern.seam!.timesPatch < 1])).toEqual([['NONE', true], ['NONE', true]]);
    // Colours: both sampled patches are busy and within the threshold of what was stated; the frame names no sample.
    expect(results.colours.map((colour) => [colour.material, colour.outcome])).toEqual([['rope', 'SAME'], ['cushion', 'SAME'], ['frame', 'NO_SAMPLE']]);

    expect(table.rows.filter((row) => row.level === 'FAIL')).toEqual([]);
    expect(table.rows.filter((row) => row.level === 'FLAG')).toEqual([]);
    expect(table.band).toBe('GOOD');
    expect(table.uncheckedLayers).toEqual(['detail', 'materials']);
    expect(table.rows.filter((row) => row.code === 'PARTS_INTERSECT' || row.code === 'PART_FLOATS').map((row) => [row.level, row.calibrated])).toEqual([['OK', true], ['OK', true]]);
  });

  it('the fault of plan rule 19 on the real photos: a mirrored tile of the linen and of the rope fails, the wrapped one does not', async () => {
    const draft = json<{ materials: { id: string; color: string; swatch: { photo: number; left: number; top: number; right: number; bottom: number; widthMm: number; quarterTurn: boolean } }[] }>(`${RUN}/round-0/draft.json`);
    const files = json<{ file: string }[]>(`${PRODUCT}/prepared/index.json`);
    const seen: Record<string, string[]> = {};
    for (const id of ['cushion', 'rope']) {
      const material = draft.materials.find((m) => m.id === id)!;
      const { photo: index, left, top, right, bottom, widthMm, quarterTurn } = material.swatch;
      const photo = await decodePhoto(readFileSync(`${PRODUCT}/prepared/${files[index]!.file}`), { maxPixels: PREPARED_PHOTO_PIXELS });
      const rect = [left, top, right, bottom] as const;
      const patch = (await swatchPatchGrey(photo, rect, widthMm / 1000))!;
      seen[id] = [];
      for (const tiling of ['wrap', 'mirror'] as const) {
        const tile = (await swatchTileDecoded(photo, rect, widthMm / 1000, quarterTurn, material.color, tiling))!;
        const read = checkPattern({ patch: patch.patch, tile: await tileGrey(tile.jpeg), quarterTurn, squareWidth: patch.squareWidth, repeat: tile.repeat });
        seen[id]!.push(read.direction.outcome);
        expect(read.scale.outcome).toBe('KEPT');
      }
    }
    // The linen has no one direction (its weave is fine and its folds run several ways), so the wrapped tile cannot be
    // held to one; the mirrored tile is caught all the same, by its symmetry: that is the X the owner saw.
    expect(seen.cushion![0]).toMatch(/^(NO_DIRECTION|MIXED)$/);
    expect(seen.cushion![1]).toBe('MIRRORED');
    expect(seen.rope).toEqual(['KEPT', 'MIRRORED']);
  });

  it('the seam on the real photos: the tile of the rope as it was made until 2026-11-15 fails, as it is made now it passes', async () => {
    const draft = json<{ materials: { id: string; color: string; swatch: { photo: number; left: number; top: number; right: number; bottom: number; widthMm: number; quarterTurn: boolean } }[] }>(`${RUN}/round-0/draft.json`);
    const files = json<{ file: string }[]>(`${PRODUCT}/prepared/index.json`);
    const material = draft.materials.find((m) => m.id === 'rope')!;
    const { photo: index, left, top, right, bottom, widthMm, quarterTurn } = material.swatch;
    const photo = await decodePhoto(readFileSync(`${PRODUCT}/prepared/${files[index]!.file}`), { maxPixels: PREPARED_PHOTO_PIXELS });
    const rect = [left, top, right, bottom] as const;
    const patch = (await swatchPatchGrey(photo, rect, widthMm / 1000))!;
    // Before: the patch faded both ways at once. A step of 61 grey levels across the tile's level middle line where
    // its neighbours differ by 3: 6.8 times the hardest step the rope itself has.
    const before = checkPattern({ patch: patch.patch, tile: productWrap(patch.patch), quarterTurn, squareWidth: patch.squareWidth, repeat: patch.squareWidth }).seam;
    expect(before).toMatchObject({ outcome: 'SEAM' });
    expect(before.timesPatch).toBeGreaterThan(5);
    expect(before.stepGrey).toBeGreaterThan(40);
    const tile = (await swatchTileDecoded(photo, rect, widthMm / 1000, quarterTurn, material.color, 'wrap'))!;
    const now = checkPattern({ patch: patch.patch, tile: await tileGrey(tile.jpeg), quarterTurn, squareWidth: patch.squareWidth, repeat: tile.repeat }).seam;
    console.info(`\nSEAM of the rope's tile: before ${JSON.stringify(before)}\n                        now    ${JSON.stringify(now)}\n`);
    expect(now).toMatchObject({ outcome: 'NONE' });
    expect(now.timesPatch).toBeLessThan(1);
    expect(now.stepGrey).toBeLessThan(before.stepGrey / 5);
  });
});
