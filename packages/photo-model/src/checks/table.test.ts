import { BLUEPRINT_EXAMPLE_SIZE } from '@keyif/scene-engine/blueprint';
import { describe, expect, it } from 'vitest';
import { buildPhotoModelGlb } from '../build.js';
import { ALL_ON, RICH_DRAFT, fronted, striped } from '../fixtures.testutil.js';
import { box, built, p, stringChair } from './checks.testutil.js';
import { checkColour } from './colour.js';
import { FRAME_MIN_FEET, checkDetail, checkFrameMeasured, checkSize, type SizeComparisonInput } from './flags.js';
import { checkPartsIntersect } from './intersect.js';
import { checkPartFloats } from './support.js';
import { BUILDER_ISSUE_LEVEL, CALIBRATED_CODES, CHECK_CALIBRATED, assembleCheckTable, vendorBand, type CheckDetail, type CheckRow, type CheckTableInput } from './table.js';
import { checkPhotoModelVersion } from './version.js';

const comparison = (verdict: SizeComparisonInput['verdict'], worst: number): SizeComparisonInput => ({
  verdict,
  scan: { long: 774, short: 741, height: 790 },
  declared: { long: 820, short: 700, height: 800 },
  worst,
  worstDimension: 'long',
  thresholds: { record: 1.15, ask: 1.35 },
});
const chair = stringChair(80, 'seat');
/** A version with nothing to say against it: a scan that matches and measured the frame, a clean build, a valid file. */
const clean = (over: Partial<CheckTableInput> = {}): CheckTableInput => ({
  size: checkSize(comparison('MATCH', 1.059)),
  builderIssues: [],
  intersect: checkPartsIntersect(chair.instances, chair.blueprint),
  floats: checkPartFloats(chair.instances, chair.blueprint),
  connections: { ends: [{ bar: 'side_leg', end: 'from', gap: 0, touches: 'floor', problem: null }, { bar: 'side_leg', end: 'to', gap: 2, touches: 'hoop', problem: null }] },
  frame: checkFrameMeasured({ framePresent: true, scan: { landmarksUsable: true, landmarksBlockedBy: [], feet: 3 } }),
  detail: checkDetail(chair.instances, chair.blueprint),
  colours: [checkColour({ material: 'cloth', stated: '#b8a68a', sampled: '#b6a58c', spread: 4, used: 'stated' }, 'fabric')],
  swatches: [{ material: 'cloth', outcome: 'used', repeat: 0.185, photoColour: '#b5aca2' }],
  patterns: [],
  validation: [],
  ...over,
});
const rowOf = (rows: CheckRow[], code: string) => rows.find((row) => row.code === code)!;
const sunk = stringChair(-120, null);
const lifted = stringChair(80, null);

describe('the size verdict and the layers nothing checks', () => {
  it('SIZE: the scan\'s verdict is the result; without a scan the size is unchecked', () => {
    expect(checkSize(comparison('MATCH', 1.059))).toMatchObject({ outcome: 'MATCH' });
    expect(checkSize(comparison('RECORDED', 1.2)).outcome).toBe('RECORDED');
    expect(checkSize(comparison('MISMATCH', 1.4)).outcome).toBe('MISMATCH');
    expect(checkSize(null)).toEqual({ outcome: 'UNCHECKED', comparison: null });
    expect(checkSize(undefined).outcome).toBe('UNCHECKED');
  });

  it('FRAME_UNMEASURED: a frame is measured only with a scan whose landmarks may be used and that shows three feet', () => {
    expect(FRAME_MIN_FEET).toBe(3);
    const usable = { landmarksUsable: true, landmarksBlockedBy: [], feet: 3 } as const;
    expect(checkFrameMeasured({ framePresent: true, scan: usable })).toEqual({ outcome: 'MEASURED', reason: null, blockedBy: [], feet: 3 });
    expect(checkFrameMeasured({ framePresent: true, scan: { ...usable, feet: 2 } })).toEqual({ outcome: 'UNMEASURED', reason: 'FEW_FEET', blockedBy: [], feet: 2 });
    expect(checkFrameMeasured({ framePresent: true, scan: { landmarksUsable: false, landmarksBlockedBy: ['YAW_UNTRUSTED', 'SIZE_MISMATCH'], feet: 4 } })).toEqual({ outcome: 'UNMEASURED', reason: 'LANDMARKS_BLOCKED', blockedBy: ['YAW_UNTRUSTED', 'SIZE_MISMATCH'], feet: 4 });
    expect(checkFrameMeasured({ framePresent: true, scan: null })).toEqual({ outcome: 'UNMEASURED', reason: 'NO_SCAN', blockedBy: [], feet: null });
    // No frame parts: there is nothing to measure, with or without a scan.
    expect(checkFrameMeasured({ framePresent: false, scan: null }).outcome).toBe('NO_FRAME');
    expect(checkFrameMeasured({ framePresent: false, scan: usable }).outcome).toBe('NO_FRAME');
  });

  it('DETAIL_UNCHECKED: counts the detail there is to look at; none of it is checked', async () => {
    const output = await buildPhotoModelGlb(RICH_DRAFT, BLUEPRINT_EXAMPLE_SIZE, [await striped(), await fronted()], ALL_ON);
    const checks = await checkPhotoModelVersion({ output, size: BLUEPRINT_EXAMPLE_SIZE, photos: [await striped(), await fronted()], scan: null, framePresent: false, connections: null, validation: null });
    // The worked example: three doors, each with a bar handle.
    expect(checks.results.detail).toEqual({ outcome: 'UNCHECKED', handles: 3, framedFronts: 0, recesses: 0 });
    expect(checkDetail(chair.instances, chair.blueprint)).toEqual({ outcome: 'UNCHECKED', handles: 0, framedFronts: 0, recesses: 0 });
  });
});

describe('the check table of a version', () => {
  it('a version with nothing against it: every check that ran is OK, detail is not checked, the band is good', () => {
    const table = assembleCheckTable(clean());
    expect(table.rows.map((row) => [row.code, row.layer, row.level, row.independent])).toEqual([
      ['SIZE_MISMATCH', 'size', 'OK', 'yes'],
      ['BUILDER', 'structure', 'OK', 'partly'],
      ['PARTS_INTERSECT', 'structure', 'OK', 'partly'],
      ['PART_FLOATS', 'structure', 'OK', 'partly'],
      ['FRAME_END_LOOSE', 'frame', 'OK', 'partly'],
      ['FRAME_UNMEASURED', 'frame', 'OK', 'yes'],
      ['DETAIL_UNCHECKED', 'detail', 'NOT_CHECKED', 'no'],
      ['COLOUR_DIFFERS', 'materials', 'OK', 'yes'],
      ['SWATCH_USED', 'materials', 'OK', 'yes'],
      ['GLB_VALIDATION', 'file', 'OK', 'yes'],
    ]);
    expect(table.band).toBe('GOOD');
    expect(table.uncheckedLayers).toEqual(['detail']);
    expect(table.counts).toEqual({ FAIL: 0, FLAG: 0, OK: 9, NOT_CHECKED: 1 });
    expect(rowOf(table.rows, 'SIZE_MISMATCH').detail).toEqual({ verdict: 'MATCH', worst: 1.059, worstDimension: 'long', scanMm: { long: 774, short: 741, height: 790 }, declaredMm: { long: 820, short: 700, height: 800 }, record: 1.15, ask: 1.35 });
  });

  it('with no scan, no frame run and no validation: the layers nothing checked are named, and do not lower the band', () => {
    const table = assembleCheckTable(clean({ size: checkSize(null), frame: checkFrameMeasured({ framePresent: true, scan: null }), connections: null, validation: null }));
    expect(table.rows.filter((row) => row.level === 'NOT_CHECKED').map((row) => [row.code, row.independent, row.detail])).toEqual([
      ['SIZE_UNCHECKED', 'no', { reason: 'NO_SCAN' }],
      ['FRAME_END_LOOSE', 'partly', { reason: 'NOT_RUN' }],
      ['FRAME_UNMEASURED', 'no', { outcome: 'UNMEASURED', reason: 'NO_SCAN', blockedBy: [], feet: null }],
      ['DETAIL_UNCHECKED', 'no', { handles: 0, framedFronts: 0, recesses: 0 }],
      ['GLB_VALIDATION', 'yes', { reason: 'NOT_RUN' }],
    ]);
    expect(table.uncheckedLayers).toEqual(['size', 'frame', 'detail', 'file']);
    expect(table.band).toBe('GOOD');
  });

  it('what no geometry was built for is not checked, never passed', () => {
    const table = assembleCheckTable(clean({ intersect: null, floats: null, detail: null, builderIssues: [{ code: 'EMPTY' }] }));
    expect(rowOf(table.rows, 'PARTS_INTERSECT')).toMatchObject({ level: 'NOT_CHECKED', detail: { reason: 'NOT_BUILT' } });
    expect(rowOf(table.rows, 'PART_FLOATS')).toMatchObject({ level: 'NOT_CHECKED', detail: { reason: 'NOT_BUILT' } });
    expect(rowOf(table.rows, 'EMPTY')).toMatchObject({ level: 'FAIL', layer: 'structure' });
    expect(table.band).toBe('NEEDS_WORK');
  });

  it('a check that is not calibrated flags what it finds; calibrated, it fails and asks', () => {
    expect(CHECK_CALIBRATED).toEqual({ SIZE_MISMATCH: false, PARTS_INTERSECT: true, PART_FLOATS: true, COLOUR_DIFFERS: false, PATTERN_DIRECTION: false, PATTERN_SCALE: false });
    const found = clean({
      size: checkSize(comparison('MISMATCH', 1.4)),
      intersect: checkPartsIntersect(sunk.instances, sunk.blueprint),
      floats: checkPartFloats(lifted.instances, lifted.blueprint),
      colours: [checkColour({ material: 'cloth', stated: '#b8a68a', sampled: '#5b4a36', spread: 6, used: 'stated' }, 'fabric')],
    });
    // As decided on 2026-11-15: parts through each other and parts that float fail and ask now; the size and the
    // colour flag what they find, without a question, until they are calibrated.
    const before = assembleCheckTable(found);
    for (const code of ['PARTS_INTERSECT', 'PART_FLOATS']) expect(rowOf(before.rows, code)).toMatchObject({ level: 'FAIL', calibrated: true, question: true });
    for (const code of ['SIZE_MISMATCH', 'COLOUR_DIFFERS']) expect(rowOf(before.rows, code)).toMatchObject({ level: 'FLAG', calibrated: false, question: false });
    expect(before.band).toBe('NEEDS_WORK');
    expect([before.counts.FAIL, before.counts.FLAG]).toEqual([2, 2]);
    // Held back, every one of them only flags: the band is not lowered.
    const none = Object.fromEntries(CALIBRATED_CODES.map((code) => [code, false]));
    const held = assembleCheckTable({ ...found, calibrated: none });
    for (const code of ['SIZE_MISMATCH', 'PARTS_INTERSECT', 'PART_FLOATS', 'COLOUR_DIFFERS']) expect(rowOf(held.rows, code)).toMatchObject({ level: 'FLAG', calibrated: false, question: false });
    expect(held.band).toBe('GOOD');
    const all = Object.fromEntries(CALIBRATED_CODES.map((code) => [code, true]));
    const after = assembleCheckTable({ ...found, calibrated: all });
    for (const code of ['SIZE_MISMATCH', 'PARTS_INTERSECT', 'PART_FLOATS']) expect(rowOf(after.rows, code)).toMatchObject({ level: 'FAIL', calibrated: true, question: true });
    expect(rowOf(after.rows, 'COLOUR_DIFFERS')).toMatchObject({ level: 'FAIL', question: false });
    expect(after.band).toBe('NEEDS_WORK');
    // One at a time: only the calibrated one fails.
    const one = assembleCheckTable({ ...found, calibrated: { ...none, PART_FLOATS: true } });
    expect(one.rows.filter((row) => row.level === 'FAIL').map((row) => row.code)).toEqual(['PART_FLOATS']);
    expect(rowOf(one.rows, 'PART_FLOATS').detail).toMatchObject({ count: 1, toleranceMm: 5, lyingReachMm: 30, floating: [{ parts: ['rim', 'cushion'], kind: 'NO_SUPPORT' }] });
    expect(rowOf(one.rows, 'PARTS_INTERSECT').detail).toMatchObject({ toleranceMm: 3, pairs: expect.arrayContaining([expect.objectContaining({ kind: expect.stringMatching(/PIERCES|CUTS|SUNK/) })]) });
  });

  it('a size that is only recorded, and a colour whose sample is busy, never fail, calibrated or not', () => {
    const all = Object.fromEntries(CALIBRATED_CODES.map((code) => [code, true]));
    const table = assembleCheckTable(clean({ size: checkSize(comparison('RECORDED', 1.2)), colours: [checkColour({ material: 'cloth', stated: '#b8a68a', sampled: '#5b4a36', spread: 47.9, used: 'stated' }, 'fabric'), checkColour({ material: 'steel', stated: '#26282a', sampled: null, spread: null, used: 'stated' }, 'metal_painted')], calibrated: all }));
    expect(rowOf(table.rows, 'SIZE_MISMATCH')).toMatchObject({ level: 'OK', detail: { verdict: 'RECORDED', worst: 1.2 } });
    expect(table.rows.filter((row) => row.code === 'COLOUR_DIFFERS').map((row) => [row.detail.material, row.level, row.detail.outcome])).toEqual([['cloth', 'FLAG', 'DIFFERS_UNSURE'], ['steel', 'NOT_CHECKED', 'NO_SAMPLE']]);
    expect(table.band).toBe('GOOD');
  });

  it('builder issues: one row per code with its parts; what the builder repaired is a flag, what it lost is a fail', () => {
    const table = assembleCheckTable(clean({ builderIssues: [{ code: 'PART_CLAMPED', part: 'top' }, { code: 'PART_CLAMPED', part: 'leg' }, { code: 'PART_CLAMPED', part: 'top' }, { code: 'DUPLICATE_PART', part: 'leg' }, { code: 'NOT_ON_FLOOR' }, { code: 'SWATCH_ON_REFLECTIVE' }] }));
    expect(table.rows.filter((row) => row.layer === 'structure').slice(0, 3).map((row) => [row.code, row.level, row.detail])).toEqual([
      ['PART_CLAMPED', 'FAIL', { parts: ['top', 'leg'], count: 2 }],
      ['DUPLICATE_PART', 'FLAG', { parts: ['leg'], count: 1 }],
      ['NOT_ON_FLOOR', 'FAIL', { parts: [], count: 0 }],
    ]);
    expect(table.rows.some((row) => row.code === 'BUILDER')).toBe(false);
    expect(table.band).toBe('NEEDS_WORK');
    expect(Object.keys(BUILDER_ISSUE_LEVEL).length).toBe(13);
  });

  it('a loose frame end fails and asks; a wrong file fails', () => {
    const loose = assembleCheckTable(clean({ connections: { ends: [{ bar: 'back_bar', end: 'to', gap: 37, touches: null, problem: null }, { bar: 'arm', end: 'from', gap: 0, touches: 'hub ring', problem: 'it ends in the open centre of the hub; it must end on the hub\'s ring' }, { bar: 'arm', end: 'to', gap: 0, touches: 'floor', problem: null }] } }));
    expect(rowOf(loose.rows, 'FRAME_END_LOOSE')).toMatchObject({ level: 'FAIL', question: true, detail: { ends: 3, count: 2, loose: [{ bar: 'back_bar', end: 'to', gapMm: 37, kind: 'LOOSE' }, { bar: 'arm', end: 'from', gapMm: 0, kind: 'WRONG_PLACE' }] } });
    expect(loose.band).toBe('NEEDS_WORK');
    const invalid = assembleCheckTable(clean({ validation: [{ code: 'DIMENSION_MISMATCH' }, { code: 'TOO_MANY_TRIANGLES' }, { code: 'DIMENSION_MISMATCH' }] }));
    expect(invalid.rows.filter((row) => row.layer === 'file').map((row) => [row.code, row.level, row.detail])).toEqual([['DIMENSION_MISMATCH', 'FAIL', { count: 2 }], ['TOO_MANY_TRIANGLES', 'FAIL', { count: 1 }]]);
    expect(invalid.band).toBe('NEEDS_WORK');
  });

  it('swatches and photos: a patch too small asks for a close-up, a missing view for a photo: re-shoot', () => {
    const table = assembleCheckTable(clean({ swatches: [{ material: 'a', outcome: 'used', repeat: 0.4, photoColour: '#808080' }, { material: 'b', outcome: 'too-small', repeat: null, photoColour: null }, { material: 'c', outcome: 'reflective', repeat: null, photoColour: null }, { material: 'd', outcome: 'no-photo', repeat: null, photoColour: null }, { material: 'e', outcome: 'off', repeat: null, photoColour: null }] }));
    expect(table.rows.filter((row) => row.code.startsWith('SWATCH_')).map((row) => [row.code, row.level, row.reshoot, row.detail.material])).toEqual([
      ['SWATCH_USED', 'OK', false, 'a'],
      ['SWATCH_TOO_SMALL', 'FLAG', true, 'b'],
      ['SWATCH_ON_REFLECTIVE', 'FLAG', false, 'c'],
      ['SWATCH_NO_PHOTO', 'FLAG', false, 'd'],
      ['SWATCH_OFF', 'NOT_CHECKED', false, 'e'],
    ]);
    expect(table.band).toBe('RESHOOT');
    const missing = assembleCheckTable(clean({ missingSlots: ['SIDE', 'DIAGONAL_LEFT'] }));
    expect(rowOf(missing.rows, 'SLOT_MISSING')).toMatchObject({ layer: 'photos', level: 'FLAG', reshoot: true, detail: { slots: ['SIDE', 'DIAGONAL_LEFT'] } });
    expect(missing.band).toBe('RESHOOT');
    // Re-shoot is said before needs work: with a loose end as well, the vendor is still sent to the camera first.
    expect(assembleCheckTable(clean({ missingSlots: ['SIDE'], builderIssues: [{ code: 'EMPTY' }] })).band).toBe('RESHOOT');
  });

  it('the band has three steps and reads the rows alone', () => {
    const none = { level: 'OK', question: false, reshoot: false } as const;
    expect(vendorBand([])).toBe('GOOD');
    expect(vendorBand([none, { ...none, level: 'FLAG' }, { ...none, level: 'NOT_CHECKED' }])).toBe('GOOD');
    expect(vendorBand([none, { ...none, level: 'FAIL' }])).toBe('NEEDS_WORK');
    expect(vendorBand([none, { ...none, level: 'FLAG', question: true }])).toBe('NEEDS_WORK');
    expect(vendorBand([{ ...none, level: 'FAIL' }, { ...none, level: 'FLAG', reshoot: true }])).toBe('RESHOOT');
    // The input has no field for a score, a rating or a referee's verdict (plan rule 21).
    expect(Object.keys(clean()).sort()).toEqual(['builderIssues', 'colours', 'connections', 'detail', 'floats', 'frame', 'intersect', 'patterns', 'size', 'swatches', 'validation']);
  });

  it('every detail is numbers, codes and ids: no sentence reaches a row, not even the builder\'s or the connection check\'s', () => {
    const input = clean({
      size: checkSize(comparison('MISMATCH', 1.4)),
      builderIssues: [{ code: 'PART_CLAMPED', part: 'top', detail: 'reached outside the declared box and was cut back' } as never],
      intersect: checkPartsIntersect(sunk.instances, sunk.blueprint),
      floats: checkPartFloats(lifted.instances, lifted.blueprint),
      connections: { ends: [{ bar: 'arm', end: 'from', gap: 0, touches: 'bar back_bar (mirror)', problem: 'it meets the end of back_bar at the hub; each bar touches the hub\'s ring at its own side' }] },
      validation: [{ code: 'DIMENSION_MISMATCH', message: 'The model is 12% wider than declared.' } as never],
      missingSlots: ['SIDE'],
    });
    const strings: string[] = [];
    const walk = (value: CheckDetail[string] | CheckDetail): void => {
      if (typeof value === 'string') strings.push(value);
      else if (Array.isArray(value)) value.forEach((each) => walk(each as CheckDetail));
      else if (value && typeof value === 'object') Object.values(value).forEach((each) => walk(each as CheckDetail));
    };
    const table = assembleCheckTable(input);
    for (const row of table.rows) walk(row.detail);
    expect(strings.length).toBeGreaterThan(10);
    for (const text of strings) expect(text).toMatch(/^[#A-Za-z0-9_.-]+$/);
  });
});

describe('every check of a built version', () => {
  it('runs on what the build made: the worked example with its photos', async () => {
    const photos = [await striped(), await fronted()];
    const output = await buildPhotoModelGlb(RICH_DRAFT, BLUEPRINT_EXAMPLE_SIZE, photos, ALL_ON);
    const { table, results } = await checkPhotoModelVersion({ output, size: BLUEPRINT_EXAMPLE_SIZE, photos, scan: null, framePresent: false, connections: null, validation: [] });
    // The sample is a wardrobe with a hoop, a fan of cords and a cane panel put inside its solid body to exercise every
    // primitive: three parts sunk in a solid, which is what the check says.
    expect(results.intersect!.pairs.map((pair) => [pair.a, pair.b, pair.kind])).toEqual([['body', 'hoop', 'SUNK'], ['body', 'seat', 'SUNK'], ['body', 'top', 'SUNK']]);
    expect(results.floats).toMatchObject({ count: 0 });
    // The tiles of the three patterned materials came from upright stripes; one was turned a quarter by the draft.
    expect(results.patterns.map((pattern) => [pattern.material, pattern.direction?.outcome, pattern.scale?.outcome, pattern.reason])).toEqual([
      ['plinth', 'KEPT', 'KEPT', null],
      ['rope', 'KEPT', 'KEPT', null],
      ['cane', 'KEPT', 'KEPT', null],
    ]);
    expect(results.patterns[1]!.direction).toMatchObject({ patchDeg: expect.closeTo(90, 0), expectedDeg: expect.closeTo(0, 0) });
    expect(table.rows.filter((row) => row.code === 'PATTERN_DIRECTION').every((row) => row.level === 'OK' && row.independent === 'partly' && !row.calibrated)).toBe(true);
    expect(rowOf(table.rows, 'SIZE_UNCHECKED').level).toBe('NOT_CHECKED');
    expect(rowOf(table.rows, 'FRAME_UNMEASURED')).toMatchObject({ level: 'OK', detail: { outcome: 'NO_FRAME' } });
    expect(table.rows.some((row) => row.code === 'FRAME_END_LOOSE')).toBe(false);
    expect(rowOf(table.rows, 'GLB_VALIDATION').level).toBe('OK');
    // What fails is what is wrong with the sample: the three parts sunk in its body.
    expect(table.rows.filter((row) => row.level === 'FAIL').map((row) => row.code)).toEqual(['PARTS_INTERSECT']);
    expect(table.rows.filter((row) => row.code === 'PATTERN_SEAM').map((row) => row.level)).toEqual(['OK', 'OK', 'OK']);
    expect(table.band).toBe('NEEDS_WORK');
  });

  it('a tile of mirror images and a tile with a seam fail now, calibrated or not: they are our own code\'s', () => {
    const direction = { outcome: 'MIRRORED', patchDeg: 60.1, patchCoherence: 0.5, expectedDeg: 60.1, tileDeg: [58.5, 121.6, 121.5, 58.4], tileCoherence: [0.48, 0.48, 0.48, 0.48], worstDeg: 61.5, toleranceDeg: 15, tileMirror: [1, 1], patchMirror: [0.05, 0.02] } as const;
    const scale = { outcome: 'KEPT', repeatMm: 16, expectedRepeatMm: 15.8, patchPeriodMm: null, tilePeriodMm: null } as const;
    const seam = { outcome: 'NONE', ratio: 2.4, line: 'EDGE_UPRIGHT', stepGrey: 5.1, usualGrey: 2.1, patchRatio: 3.21, timesPatch: 0.75, timesMost: 2, stepLeast: 3 } as const;
    const pattern = (over: object) => ({ material: 'rope', direction: { ...direction, outcome: 'KEPT' }, scale, seam, reason: null, ...over }) as CheckTableInput['patterns'][number];
    const mirrored = assembleCheckTable(clean({ patterns: [pattern({ direction: { ...direction, tileDeg: [...direction.tileDeg], tileCoherence: [...direction.tileCoherence], tileMirror: [1, 1], patchMirror: [0.05, 0.02] } })] }));
    expect(rowOf(mirrored.rows, 'PATTERN_DIRECTION')).toMatchObject({ level: 'FAIL', question: false, detail: { material: 'rope', outcome: 'MIRRORED', tileMirror: [1, 1] } });
    expect(mirrored.band).toBe('NEEDS_WORK');
    // A direction that only turned is still a flag until the tolerance is calibrated.
    const turned = assembleCheckTable(clean({ patterns: [pattern({ direction: { ...direction, outcome: 'TURNED' } })] }));
    expect(rowOf(turned.rows, 'PATTERN_DIRECTION')).toMatchObject({ level: 'FLAG', calibrated: false, question: false });
    expect(turned.band).toBe('GOOD');
    const seamed = assembleCheckTable(clean({ patterns: [pattern({ seam: { ...seam, outcome: 'SEAM', ratio: 21.86, line: 'MID_LEVEL', stepGrey: 61.2, usualGrey: 2.8, timesPatch: 6.81 } })] }));
    expect(rowOf(seamed.rows, 'PATTERN_SEAM')).toMatchObject({ level: 'FAIL', independent: 'partly', detail: { outcome: 'SEAM', timesPatch: 6.81, line: 'MID_LEVEL' } });
    expect(seamed.band).toBe('NEEDS_WORK');
    const unread = assembleCheckTable(clean({ patterns: [{ material: 'rope', direction: null, scale: null, seam: null, reason: 'NOT_APPLIED' }] }));
    expect(unread.rows.filter((row) => row.code.startsWith('PATTERN_')).map((row) => [row.code, row.level, row.detail.reason])).toEqual([['PATTERN_DIRECTION', 'NOT_CHECKED', 'NOT_APPLIED'], ['PATTERN_SCALE', 'NOT_CHECKED', 'NOT_APPLIED'], ['PATTERN_SEAM', 'NOT_CHECKED', 'NOT_APPLIED']]);
  });

  it('checks nothing it was not given: a draft that cannot be read gives a table of what was not checked', async () => {
    const output = await buildPhotoModelGlb('not a draft', BLUEPRINT_EXAMPLE_SIZE, [], ALL_ON);
    expect(output.report.ok).toBe(false);
    const { table } = await checkPhotoModelVersion({ output, size: BLUEPRINT_EXAMPLE_SIZE, photos: [], scan: null, framePresent: false, connections: null, validation: null });
    expect(table.rows.map((row) => [row.code, row.level])).toEqual([
      ['SIZE_UNCHECKED', 'NOT_CHECKED'],
      ['BUILDER', 'OK'],
      ['PARTS_INTERSECT', 'NOT_CHECKED'],
      ['PART_FLOATS', 'NOT_CHECKED'],
      ['FRAME_UNMEASURED', 'OK'],
      ['DETAIL_UNCHECKED', 'NOT_CHECKED'],
      ['GLB_VALIDATION', 'NOT_CHECKED'],
    ]);
  });

  it('a floating part in a built version reaches the table with its numbers', () => {
    const hovering = built({ boxes: [box('base', p(0, 0, 0), p(1000, 300, 600)), box('shelf', p(200, 340, 100), p(800, 360, 500), { role: 'shelf' })] }, { width: 1, depth: 0.6, height: 1 });
    const table = assembleCheckTable(clean({ intersect: checkPartsIntersect(hovering.instances, hovering.blueprint), floats: checkPartFloats(hovering.instances, hovering.blueprint) }));
    expect(rowOf(table.rows, 'PART_FLOATS')).toMatchObject({ level: 'FAIL', question: true, detail: { count: 1, floating: [{ parts: ['shelf'], kind: 'NO_SUPPORT', gapMm: 40, nearest: 'base', contacts: 0 }] } });
  });
});
