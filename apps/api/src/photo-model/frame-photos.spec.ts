import type { CheckRow } from '@keyif/photo-model';
import { describe, expect, it } from 'vitest';
import {
  TABLE_BACK_LEG_TRACES, TABLE_DRAFT, TABLE_PHOTO_FRAME_ANSWER, TABLE_PHOTO_FRAME_CONTRADICTS, TABLE_PHOTO_FRAME_ONE_VIEW, TABLE_PHOTO_U_ANSWER, TABLE_PHOTO_VIEWS, TABLE_SIZE,
} from './__fixtures__/frame-fixtures';
import { boxMmOf, connectionsInputOf, withFrameRows } from './frame-layer';
import {
  assemblePhotoFrame, assemblePhotoFrameSafely, barsThroughParts, fitPhotoFrame, photoFrameAnswerOf, photoFrameCondition, photoFrameEvidenceOf, photoFrameNoneOf,
  photoFrameRecordOf, photoFrameToleranceMm, photoFrameViewsOf, projectPoint, triangulate, type PhotoCamera, type PhotoFrameEvidence,
} from './frame-photos';
import { PHOTO_FRAME_SCHEMA } from './prompts';
import { tableOfRows } from './round-checks';

/**
 * OC-10a part 8b: the frame fitted from traced photos. The observations in `frame-fixtures.ts` were worked out by hand from
 * the table's draft (three level cameras: front, front-left diagonal, left side), so a fit that round-trips its own code
 * cannot pass by accident. No model call.
 */
const box = boxMmOf(TABLE_SIZE);
const set = { slots: ['FRONT', 'DIAGONAL_LEFT', 'SIDE', 'CLOSEUP'], frames: [0, 1, 2, 3].map(() => ({ width: 64, height: 64 })) };
const views = photoFrameViewsOf(set, [0, 1, 2, 3]);
const evidence = (): PhotoFrameEvidence => photoFrameEvidenceOf(TABLE_DRAFT, box, views)!;
const near = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }, mm: number) => {
  expect(Math.abs(a.x - b.x), `x ${a.x} vs ${b.x}`).toBeLessThanOrEqual(mm);
  expect(Math.abs(a.y - b.y), `y ${a.y} vs ${b.y}`).toBeLessThanOrEqual(mm);
  expect(Math.abs(a.z - b.z), `z ${a.z} vs ${b.z}`).toBeLessThanOrEqual(mm);
};
const unmeasuredRow: CheckRow = { code: 'FRAME_UNMEASURED', layer: 'frame', level: 'NOT_CHECKED', independent: 'no', calibrated: true, question: false, reshoot: false, detail: { outcome: 'UNMEASURED', reason: 'NO_SCAN' } };

describe('part 8b: the photos and the condition', () => {
  it('only FRONT, the diagonals and SIDE are fitted, each with its stored aspect; the condition needs a thin frame and two of them', () => {
    expect(views).toEqual([{ photo: 0, slot: 'FRONT', aspect: 1 }, { photo: 1, slot: 'DIAGONAL_LEFT', aspect: 1 }, { photo: 2, slot: 'SIDE', aspect: 1 }]);
    expect(photoFrameViewsOf({ slots: ['FRONT', 'BACK'], frames: [{ width: 1600, height: 1200 }, { width: 10, height: 10 }] }, [0, 1])).toEqual([{ photo: 0, slot: 'FRONT', aspect: 1600 / 1200 }]);
    expect(photoFrameCondition(TABLE_DRAFT, views)).toEqual({ run: true, skip: null, unmeasured: false });
    expect(photoFrameCondition(TABLE_DRAFT, views.slice(0, 1))).toEqual({ run: false, skip: 'ONE_VIEW', unmeasured: true });
    expect(photoFrameCondition({ ...TABLE_DRAFT, cylinders: [] }, views)).toMatchObject({ run: false, skip: 'NO_FRAME', unmeasured: false });
    expect(photoFrameToleranceMm(box)).toBe(54);
    expect(photoFrameToleranceMm({ width: 450, depth: 450, height: 500 })).toBe(30);
  });

  it('the schema uses only the keywords the frame schema already sends (no minimum or maximum: a refused schema pauses claims)', () => {
    const keys = new Set<string>();
    const walk = (value: unknown) => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === 'object') {
        for (const [key, inner] of Object.entries(value)) {
          keys.add(key);
          // A schema's `properties` maps property names to schemas: its keys are names, not keywords.
          if (key === 'properties' && inner && typeof inner === 'object') Object.values(inner).forEach(walk);
          else walk(inner);
        }
      }
    };
    walk(PHOTO_FRAME_SCHEMA);
    expect([...keys].filter((key) => !['type', 'additionalProperties', 'required', 'properties', 'items', 'enum', 'anyOf', 'description', 'minItems', 'maxItems'].includes(key))).toEqual([]);
    expect(keys.has('minimum') || keys.has('maximum')).toBe(false);
  });
});

describe('part 8b: cameras and triangulation', () => {
  it('a good two-and-three-view answer: FRONT and SIDE from their outlines, the diagonal from the bars, every corner within a few mm of the drawing', () => {
    const fit = fitPhotoFrame(photoFrameAnswerOf(TABLE_PHOTO_FRAME_ANSWER)!, evidence());
    const cam = (photo: number) => fit.cameras.find((c) => c.photo === photo)!;
    expect(cam(0)).toMatchObject({ slot: 'FRONT', yawDeg: 0, pitchDeg: 0, fit: 'OUTLINE' });
    expect(cam(0).scale).toBeCloseTo(0.0005, 8);
    expect(cam(2)).toMatchObject({ slot: 'SIDE', side: 'LEFT', yawDeg: -90, pitchDeg: 0, fit: 'OUTLINE' });
    expect(cam(2).scale).toBeCloseTo(0.0008, 8);
    expect(cam(1)).toMatchObject({ slot: 'DIAGONAL_LEFT', side: 'LEFT', fit: 'BARS' });
    expect(Math.abs(cam(1).yawDeg + 45)).toBeLessThan(0.5);
    expect(Math.abs(cam(1).pitchDeg)).toBeLessThan(0.5);
    expect(fit.unfit).toEqual([]);
    const back = fit.bars.find((bar) => bar.bar === 'back_leg')!;
    const front = fit.bars.find((bar) => bar.bar === 'front_leg')!;
    expect(back).toMatchObject({ refused: null, photos: [0, 1, 2] });
    // The floor end is put on the floor and the top end against the top's underside (both named by the answer: the bar's
    // centre one radius, 12 mm, below it), each within mm of the drawing.
    near(back.corners![0]!, { x: 60, y: 0, z: 60 }, 2);
    near(back.corners![1]!, { x: 200, y: 708, z: 160 }, 2);
    near(front.corners![0]!, { x: 60, y: 0, z: 930 }, 2);
    near(front.corners![1]!, { x: 200, y: 708, z: 830 }, 2);
    expect(back.corners![0]!.y).toBe(0);
    expect(back.corners![1]!.y).toBe(708);
    // The floor end was already on the floor (a move under 0.05 mm is not noted); the top end moved 12 mm.
    expect(back.snapped.map((s) => [s.end, s.onto])).toEqual([['to', 'part top']]);
    expect(Math.abs(back.snapped[0]!.mm - 12)).toBeLessThan(2);
    expect(back.maxErrorMm!).toBeLessThan(5);
    // Part 8's language: named points and straight bars between them.
    expect(fit.answer.bars.map((bar) => [bar.id, bar.from, bar.to, bar.mirror])).toEqual([['front_leg', 'pt1_0', 'pt1_1', 'x'], ['back_leg', 'pt2_0', 'pt2_1', 'x']]);
    expect(fit.answer.refused).toBeUndefined();
  });

  it('a fitted camera projects the drawing\'s points where the hand formulas put them', () => {
    const fit = fitPhotoFrame(photoFrameAnswerOf(TABLE_PHOTO_FRAME_ANSWER)!, evidence());
    const front = fit.cameras.find((c) => c.photo === 0)!;
    const p = projectPoint(front, { x: 200, y: 720, z: 160 }, box);
    // FRONT: x → 0.5·x + 50 = 150, y → 690 − 0.5·y = 330 (of 1000).
    expect(p.X * 1000).toBeCloseTo(150, 6);
    expect(p.Y * 1000).toBeCloseTo(330, 6);
    const side = fit.cameras.find((c) => c.photo === 2)!;
    const q = projectPoint(side, { x: 60, y: 0, z: 930 }, box);
    expect(q.X * 1000).toBeCloseTo(848, 6);
    expect(q.Y * 1000).toBeCloseTo(804, 6);
  });

  it('triangulation needs two photos and reports each photo\'s error in mm', () => {
    const front: PhotoCamera = { photo: 0, slot: 'FRONT', side: 'NONE', yawDeg: 0, pitchDeg: 0, scale: 0.0005, tx: 0.5, ty: 0.5, aspect: 1, fit: 'OUTLINE' };
    const side: PhotoCamera = { photo: 2, slot: 'SIDE', side: 'LEFT', yawDeg: -90, pitchDeg: 0, scale: 0.0008, tx: 0.5, ty: 0.5, aspect: 1, fit: 'OUTLINE' };
    expect(triangulate([{ cam: front, seen: { X: 0.15, Y: 0.33 } }], box)).toBeNull();
    const t = triangulate([{ cam: front, seen: { X: 0.15, Y: 0.33 } }, { cam: side, seen: { X: 0.232, Y: 0.228 } }], box)!;
    near(t.point, { x: 200, y: 720, z: 160 }, 0.01);
    expect(Math.max(...t.errors.map((e) => e.mm))).toBeLessThan(0.01);
    // The side photo puts the point 100 mm lower (0.08 of its height at 0.0008 a mm): the two photos split the difference.
    const off = triangulate([{ cam: front, seen: { X: 0.15, Y: 0.33 } }, { cam: side, seen: { X: 0.232, Y: 0.308 } }], box)!;
    expect(Math.max(...off.errors.map((e) => e.mm))).toBeGreaterThan(30);
  });
});

describe('part 8b: the assembly (the four cases the owner asked for)', () => {
  it('a good answer: the bars replace the drafted leg, every end held, four floor contacts, nothing to send back; the version reads the frame as measured', () => {
    const assembly = assemblePhotoFrame(TABLE_PHOTO_FRAME_ANSWER, evidence(), TABLE_DRAFT, {});
    expect(assembly).toMatchObject({ ok: true, buildable: true, oneView: false, removed: ['leg'], floorContacts: 4, missedFeet: [] });
    expect(assembly.connections.dangling).toEqual([]);
    expect(assembly.problems).toEqual([]);
    expect(photoFrameNoneOf(assembly)).toBeNull();
    const record = photoFrameRecordOf(assembly, evidence(), false, 4);
    expect(record).toMatchObject({ schemaVersion: 1, applied: true, source: 'PHOTOS', fixed: false, pieces: 4, feet: 0, feetAt: [], missedFeet: [], refused: [], removed: ['leg'] });
    expect((record as unknown as { photos: { cameras: unknown[]; toleranceMm: number } }).photos).toMatchObject({ toleranceMm: 54, cameras: [expect.objectContaining({ photo: 0, fit: 'OUTLINE' }), expect.objectContaining({ photo: 2 }), expect.objectContaining({ photo: 1, fit: 'BARS' })] });
    // The check thread, given no scan, says UNMEASURED; the frame layer makes the row true from the record.
    const table = withFrameRows(tableOfRows([unmeasuredRow]), { record, framePresent: true });
    expect(table.rows.find((row) => row.code === 'FRAME_UNMEASURED')).toMatchObject({ level: 'OK', detail: { outcome: 'MEASURED', source: 'PHOTOS' } });
    expect(table.rows.find((row) => row.code === 'COUNT_DIFFERS')).toMatchObject({ level: 'OK', detail: { count: 0, counted: [] } });
    // A table without the row (a stand-in builder) gets it from the frame layer.
    expect(withFrameRows(tableOfRows([]), { record, framePresent: true }).rows.find((row) => row.code === 'FRAME_UNMEASURED')).toMatchObject({ level: 'OK' });
  });

  it('a good TWO-view answer (front and side only): no diagonal needed; the corners within mm, nothing to send back', () => {
    const two = {
      ...TABLE_PHOTO_FRAME_ANSWER,
      views: [TABLE_PHOTO_VIEWS[0]!, TABLE_PHOTO_VIEWS[2]!],
      bars: TABLE_PHOTO_FRAME_ANSWER.bars.map((bar) => ({ ...bar, traces: bar.traces.filter((trace) => trace.photo !== 1) })),
    };
    const assembly = assemblePhotoFrame(two, evidence(), TABLE_DRAFT, {});
    expect(assembly.fit.cameras.map((cam) => cam.photo)).toEqual([0, 2]);
    expect(assembly.fit.bars.map((bar) => [bar.bar, bar.photos, bar.refused])).toEqual([['front_leg', [0, 2], null], ['back_leg', [0, 2], null]]);
    near(assembly.fit.bars[1]!.corners![1]!, { x: 200, y: 708, z: 160 }, 2);
    near(assembly.fit.bars[0]!.corners![0]!, { x: 60, y: 0, z: 930 }, 2);
    expect(assembly).toMatchObject({ ok: true, buildable: true, oneView: false, floorContacts: 4, problems: [] });
  });

  it('two views, front and diagonal only: the diagonal fitted from its outline places the bars within the tolerance', () => {
    const two = {
      ...TABLE_PHOTO_FRAME_ANSWER,
      views: [TABLE_PHOTO_VIEWS[0]!, TABLE_PHOTO_VIEWS[1]!],
      bars: TABLE_PHOTO_FRAME_ANSWER.bars.map((bar) => ({ ...bar, traces: bar.traces.filter((trace) => trace.photo !== 2) })),
    };
    const assembly = assemblePhotoFrame(two, evidence(), TABLE_DRAFT, {});
    const diagonal = assembly.fit.cameras.find((cam) => cam.photo === 1)!;
    expect(diagonal.fit).toBe('OUTLINE');
    expect(Math.abs(diagonal.yawDeg + 45)).toBeLessThan(5);
    expect(assembly.fit.bars.every((bar) => bar.refused === null)).toBe(true);
    // Depth now comes from the diagonal alone: within 40 mm of the drawing (its yaw is read from the outline's aspect).
    near(assembly.fit.bars[1]!.corners![0]!, { x: 60, y: 0, z: 60 }, 40);
    near(assembly.fit.bars[0]!.corners![0]!, { x: 60, y: 0, z: 930 }, 40);
    expect(assembly.buildable).toBe(true);
  });

  it('a rail between the two mirrored back legs ends on the traced leg and on its mirror twin: both ends joined, nothing sent back', () => {
    // At y = 360 the back leg passes (130, 360, 110); its twin (1670, 360, 110). Through the three cameras: FRONT (115, 510) and
    // (885, 510); DIAGONAL (173, 508) and (609, 508); SIDE (192, 516) for both ends.
    const rail = {
      id: 'back_rail', mirror: 'none', radius: null, straight: true, bends: [], fromMeets: 'bar back_leg', toMeets: 'bar back_leg', why: 'a rail between the back legs',
      traces: [
        { photo: 0, points: [{ x: 115, y: 510 }, { x: 885, y: 510 }] },
        { photo: 1, points: [{ x: 173, y: 508 }, { x: 609, y: 508 }] },
        { photo: 2, points: [{ x: 192, y: 516 }, { x: 192, y: 516 }] },
      ],
    };
    const assembly = assemblePhotoFrame({ ...TABLE_PHOTO_FRAME_ANSWER, bars: [...TABLE_PHOTO_FRAME_ANSWER.bars, rail] }, evidence(), TABLE_DRAFT, {});
    const fitted = assembly.fit.bars.find((bar) => bar.bar === 'back_rail')!;
    expect(fitted.snapped.map((s) => [s.end, s.onto])).toEqual([['from', 'bar back_leg'], ['to', 'bar back_leg']]);
    near(fitted.corners![1]!, { x: 1670, y: 360, z: 110 }, 5);
    expect(assembly.problems).toEqual([]);
    expect(assembly.connections.dangling).toEqual([]);
    expect(assembly.ok).toBe(true);
  });

  it('a U bar on each side (the db check\'s case): the diagonal falls back to its outline, the fit still agrees, four floor contacts, nothing to send back', () => {
    const assembly = assemblePhotoFrame(TABLE_PHOTO_U_ANSWER, evidence(), TABLE_DRAFT, {});
    expect(assembly.fit.cameras.find((cam) => cam.photo === 1)).toMatchObject({ fit: 'OUTLINE', side: 'LEFT' });
    expect(Math.abs(assembly.fit.cameras.find((cam) => cam.photo === 1)!.yawDeg + 45)).toBeLessThan(3);
    expect(assembly.fit.bars[0]).toMatchObject({ bar: 'side_u', refused: null, photos: [0, 1, 2] });
    expect(assembly.fit.bars[0]!.maxErrorMm!).toBeLessThan(20);
    expect(assembly).toMatchObject({ ok: true, floorContacts: 4, problems: [] });
    expect(assembly.connections.dangling).toEqual([]);
  });

  it('one view only: no corner can be placed, every bar is refused ONE_VIEW, and the drafted frame stays flagged', () => {
    const assembly = assemblePhotoFrame(TABLE_PHOTO_FRAME_ONE_VIEW, evidence(), TABLE_DRAFT, {});
    expect(assembly.oneView).toBe(true);
    expect(assembly.buildable).toBe(false);
    expect(photoFrameNoneOf(assembly)).toBe('ONE_VIEW');
    expect(assembly.build.refused.map((r) => [r.id, r.code])).toEqual([['front_leg', 'ONE_VIEW'], ['back_leg', 'ONE_VIEW']]);
    expect(assembly.build.refused[0]!.why).toContain('seen in 1 fitted photo');
  });

  it('a bar traced in one photo beside bars seen in three still keeps the drafted frame (one view anywhere is not measured)', () => {
    const answer = { ...TABLE_PHOTO_FRAME_ANSWER, bars: [TABLE_PHOTO_FRAME_ANSWER.bars[0]!, { ...TABLE_PHOTO_FRAME_ANSWER.bars[1]!, traces: TABLE_BACK_LEG_TRACES.slice(1, 2) }] };
    const assembly = assemblePhotoFrame(answer, evidence(), TABLE_DRAFT, {});
    expect(assembly.buildable).toBe(true);
    expect(photoFrameNoneOf(assembly)).toBe('ONE_VIEW');
  });

  it('contradictory views: the bar is refused VIEWS_DISAGREE with each photo\'s error; it reaches the version as an end with a problem and the frame reads as not measured', () => {
    const assembly = assemblePhotoFrame(TABLE_PHOTO_FRAME_CONTRADICTS, evidence(), TABLE_DRAFT, {});
    const refused = assembly.build.refused.find((r) => r.id === 'back_leg')!;
    expect(refused.code).toBe('VIEWS_DISAGREE');
    expect(refused.why).toMatch(/disagree on point 2 by up to \d+ mm \(photo 0: \d+ mm, photo 1: \d+ mm, photo 2: \d+ mm; at most 54 mm\)/);
    expect(assembly.fit.bars.find((bar) => bar.bar === 'back_leg')!.maxErrorMm!).toBeGreaterThan(54);
    expect(assembly.ok).toBe(false);
    expect(assembly.oneView).toBe(false);
    expect(photoFrameNoneOf(assembly)).toBeNull();
    expect(assembly.build.polylines.map((line) => line.id)).toEqual(['front_leg']);
    const record = photoFrameRecordOf(assembly, evidence(), false);
    expect(record).toMatchObject({ applied: true, refused: [{ id: 'back_leg', code: 'VIEWS_DISAGREE' }] });
    expect(connectionsInputOf(record)!.ends).toEqual(expect.arrayContaining([{ bar: 'back_leg', end: 'from', gap: 0, touches: null, problem: 'the bar could not be built (VIEWS_DISAGREE)' }]));
    const table = withFrameRows(tableOfRows([unmeasuredRow]), { record, framePresent: true });
    expect(table.rows.find((row) => row.code === 'FRAME_UNMEASURED')).toMatchObject({ level: 'NOT_CHECKED', detail: { frameLayer: 'BARS_REFUSED' } });
  });

  it('a count that differs: three legs stated, four floor contacts fitted: sent back, and COUNT_DIFFERS FAIL from the vendor\'s count only (no scan entry)', () => {
    const assembly = assemblePhotoFrame(TABLE_PHOTO_FRAME_ANSWER, evidence(), TABLE_DRAFT, { legs: 3 });
    expect(assembly.ok).toBe(false);
    expect(assembly.problems).toEqual([expect.stringContaining('the stated count of legs is exactly 3')]);
    const record = photoFrameRecordOf(assembly, evidence(), true);
    const table = withFrameRows(tableOfRows([unmeasuredRow]), { record, framePresent: true, statedLegs: 3 });
    expect(table.rows.find((row) => row.code === 'COUNT_DIFFERS')).toMatchObject({ level: 'FAIL', detail: { count: 1, counted: [{ key: 'LEGS', source: 'VENDOR', stated: 3, built: 4 }] } });
    expect(JSON.stringify(table.rows)).not.toContain('SCAN');
  });
});

describe('part 8b: the other checks', () => {
  it('a corner far outside the box is refused OUTSIDE_BOX; a trace that cannot be read is TRACE_INVALID; nothing is dropped silently', () => {
    const shifted = TABLE_BACK_LEG_TRACES.map((trace) => ({ ...trace, points: trace.points.map((p) => (p ? { ...p, y: Math.max(0, p.y - 300) } : p)) }));
    const outside = assemblePhotoFrame({ ...TABLE_PHOTO_FRAME_ANSWER, bars: [{ ...TABLE_PHOTO_FRAME_ANSWER.bars[1]!, traces: shifted }] }, evidence(), TABLE_DRAFT, {});
    expect(outside.build.refused.map((r) => r.code)).toEqual([expect.stringMatching(/^(OUTSIDE_BOX|VIEWS_DISAGREE)$/)]);
    const uneven = [{ photo: 0, points: [{ x: 80, y: 690 }, { x: 150, y: 330 }] }, { photo: 2, points: [{ x: 152, y: 804 }] }];
    const invalid = assemblePhotoFrame({ ...TABLE_PHOTO_FRAME_ANSWER, bars: [{ ...TABLE_PHOTO_FRAME_ANSWER.bars[1]!, traces: uneven }] }, evidence(), TABLE_DRAFT, {});
    expect(invalid.build.refused).toEqual([expect.objectContaining({ id: 'back_leg', code: 'TRACE_INVALID' })]);
    const range = assemblePhotoFrame({ ...TABLE_PHOTO_FRAME_ANSWER, bars: [{ ...TABLE_PHOTO_FRAME_ANSWER.bars[1]!, traces: [{ photo: 0, points: [{ x: 80, y: 1690 }, { x: 150, y: 330 }] }, TABLE_BACK_LEG_TRACES[2]!] }] }, evidence(), TABLE_DRAFT, {});
    expect(range.build.refused.map((r) => r.code)).toEqual(['TRACE_INVALID']);
    // A trace on the close-up does not count as a photo; the bar is then one view.
    const closeup = assemblePhotoFrame({ ...TABLE_PHOTO_FRAME_ANSWER, bars: [{ ...TABLE_PHOTO_FRAME_ANSWER.bars[1]!, traces: [TABLE_BACK_LEG_TRACES[0]!, { ...TABLE_BACK_LEG_TRACES[2]!, photo: 3 }] }] }, evidence(), TABLE_DRAFT, {});
    expect(closeup.build.refused.map((r) => r.code)).toEqual(['ONE_VIEW']);
  });

  it('an end far from what it names is not moved, and the fix is told how far', () => {
    const answer = { ...TABLE_PHOTO_FRAME_ANSWER, bars: TABLE_PHOTO_FRAME_ANSWER.bars.map((bar) => ({ ...bar, toMeets: 'part nothing_here' })) };
    const assembly = assemblePhotoFrame(answer, evidence(), TABLE_DRAFT, {});
    expect(assembly.problems).toEqual(expect.arrayContaining([expect.stringContaining('names part nothing_here, which is not in the model')]));
    const far = { ...TABLE_PHOTO_FRAME_ANSWER, bars: TABLE_PHOTO_FRAME_ANSWER.bars.map((bar) => ({ ...bar, fromMeets: 'bar nowhere', toMeets: 'floor' })) };
    const farAssembly = assemblePhotoFrame(far, evidence(), TABLE_DRAFT, {});
    expect(farAssembly.problems).toEqual(expect.arrayContaining([expect.stringMatching(/its to end is 720 mm from floor \(at most 54 mm/)]));
  });

  it('a bar through a part is told to the fix', () => {
    const lines = barsThroughParts([{ id: 'rail', mirror: 'none', radius: 10, points: [{ x: 100, y: 740, z: 0 }, { x: 1700, y: 740, z: 990 }] }], { solids: [{ name: 'top', role: 'top', material: 'wood', min: { x: 0, y: 720, z: 0 }, max: { x: 1800, y: 760, z: 990 } }] }, box);
    expect(lines).toEqual(['bar rail passes through part top: a bar runs beside, under or into a part, never through it']);
    expect(barsThroughParts([{ id: 'leg', mirror: 'x', radius: 10, points: [{ x: 60, y: 0, z: 60 }, { x: 200, y: 740, z: 160 }] }], { solids: [{ name: 'top', role: 'top', material: 'wood', min: { x: 0, y: 720, z: 0 }, max: { x: 1800, y: 760, z: 990 } }] }, box)).toEqual([]);
  });

  it('an answer that is not an object assembles to nothing, and the safe assembly never throws', () => {
    expect(photoFrameAnswerOf('bars')).toBeNull();
    expect(assemblePhotoFrame({ topology: 'x' }, evidence(), TABLE_DRAFT, {})).toMatchObject({ buildable: false, oneView: false });
    const safe = assemblePhotoFrameSafely(TABLE_PHOTO_FRAME_ANSWER, { ...evidence(), geometry: null as never }, TABLE_DRAFT, {});
    expect(safe).toMatchObject({ threw: true, buildable: false });
    expect(photoFrameNoneOf(safe)).toBe('NO_BARS');
    expect(TABLE_PHOTO_VIEWS).toHaveLength(3);
  });
});
