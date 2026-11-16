import type { CheckRow } from '@keyif/photo-model';
import { describe, expect, it } from 'vitest';
import {
  lookAtPoint, lookAtView, TABLE_BACK_LEG_TRACES, TABLE_DRAFT, TABLE_PHOTO_FRAME_ANSWER, TABLE_PHOTO_FRAME_CONTRADICTS, TABLE_PHOTO_FRAME_ONE_VIEW, TABLE_PHOTO_U_ANSWER,
  TABLE_PHOTO_VIEWS, TABLE_SIZE, tablePhotoPoint, type FixtureCamera,
} from './__fixtures__/frame-fixtures';
import { boxMmOf, connectionsInputOf, withFrameRows } from './frame-layer';
import {
  assemblePhotoFrame, assemblePhotoFrameSafely, barsThroughParts, BOX_CORNER_NAMES, fitPhotoFrame, focalOf, photoFrameAnswerOf, photoFrameCondition, photoFrameEvidenceOf,
  photoFrameNoneOf, photoFrameRecordOf, photoFrameToleranceMm, photoFrameViewsOf, projectPoint, triangulate, type PhotoFrameEvidence,
} from './frame-photos';
import { PHOTO_FRAME_SCHEMA } from './prompts';
import { tableOfRows } from './round-checks';

/**
 * OC-10a part 8b: the frame fitted from traced photos. The observations in `frame-fixtures.ts` and below are made by an
 * independent look-at projection (`lookAtPoint`), rounded to whole numbers as the model writes them, so a fit that round-trips
 * its own code cannot pass by accident. No model call.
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
/** A pm-5 answer: the same views without their box corners (the cameras then come from the outlines). */
const withoutCorners = <T extends { views: readonly object[] }>(answer: T): T => ({ ...answer, views: answer.views.map((view) => ({ ...view, corners: undefined })) });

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

  it('pm-6: every view lists the box\'s corners by the names the fit reads, with no union type (structured outputs allow 16 in a schema)', () => {
    const view = (PHOTO_FRAME_SCHEMA.properties.views as { items: { required: string[]; properties: { corners: { type: string; items: { required: string[]; properties: { name: { enum: string[] } } } } } } }).items;
    expect(view.required).toEqual(['photo', 'side', 'outline', 'corners']);
    expect(view.properties.corners.type).toBe('array');
    expect(view.properties.corners.items.required).toEqual(['name', 'x', 'y']);
    expect(view.properties.corners.items.properties.name.enum).toEqual([...BOX_CORNER_NAMES]);
    let unions = 0;
    const walk = (value: unknown) => {
      if (Array.isArray(value)) value.forEach(walk);
      else if (value && typeof value === 'object') {
        if ('anyOf' in value || Array.isArray((value as { type?: unknown }).type)) unions++;
        Object.values(value).forEach(walk);
      }
    };
    walk(PHOTO_FRAME_SCHEMA);
    expect(unions).toBeLessThanOrEqual(4);
    // The parser takes the first of each name and leaves out unknown names and points far outside the photo.
    const read = photoFrameAnswerOf({ bars: [], views: [{ photo: 0, side: 'NONE', outline: { left: 0, top: 0, right: 10, bottom: 10 }, corners: [{ name: 'leftBackFloor', x: 1, y: 2 }, { name: 'leftBackFloor', x: 9, y: 9 }, { name: 'middle', x: 1, y: 1 }, { name: 'rightBackTop', x: 1, y: 2500 }] }] })!;
    expect(read.views[0]!.corners).toEqual([{ name: 'leftBackFloor', at: { x: 1, y: 2 } }]);
  });

  it('the lens: 26 mm equivalent is 0.75 of the long edge on a 3:4 photo (about 960 px on 1280), 0.85 on a square one', () => {
    expect(focalOf(26, 0.75)).toBeCloseTo(0.751, 3);
    expect(focalOf(26, 1)).toBeCloseTo(0.85, 2);
  });
});

describe('part 8b: cameras and triangulation (pinhole, from the box corners)', () => {
  it('each camera from its box corners: yaw, pitch, roll and the lens recovered; every corner of the legs within a few mm of the drawing', () => {
    const fit = fitPhotoFrame(photoFrameAnswerOf(TABLE_PHOTO_FRAME_ANSWER)!, evidence());
    const cam = (photo: number) => fit.cameras.find((c) => c.photo === photo)!;
    expect(fit.unfit).toEqual([]);
    expect(cam(0)).toMatchObject({ slot: 'FRONT', fit: 'CORNERS' });
    expect(Math.abs(cam(0).yawDeg)).toBeLessThan(1);
    expect(Math.abs(cam(0).pitchDeg - 25.6)).toBeLessThan(1);
    expect(Math.abs(cam(0).focalMm - 26)).toBeLessThanOrEqual(2);
    expect(cam(1)).toMatchObject({ slot: 'DIAGONAL_LEFT', side: 'LEFT', fit: 'CORNERS' });
    expect(Math.abs(cam(1).yawDeg + 45)).toBeLessThan(1.5);
    expect(Math.abs(cam(1).pitchDeg - 27.5)).toBeLessThan(1.5);
    expect(Math.abs(Math.abs(cam(1).rollDeg) - 2)).toBeLessThan(1);
    expect([28, 30]).toContain(cam(1).focalMm);
    expect(cam(2)).toMatchObject({ slot: 'SIDE', side: 'LEFT', fit: 'CORNERS' });
    expect(Math.abs(cam(2).yawDeg + 90)).toBeLessThan(1);
    expect(Math.abs(cam(2).pitchDeg - 22.8)).toBeLessThan(1);
    expect(fit.cameras.every((c) => c.cornerRmsMm! < 10)).toBe(true);
    const back = fit.bars.find((bar) => bar.bar === 'back_leg')!;
    const front = fit.bars.find((bar) => bar.bar === 'front_leg')!;
    expect(back).toMatchObject({ refused: null, photos: [0, 1, 2] });
    // The floor end is put on the floor and the top end against the top's underside (both named by the answer: the bar's
    // centre one radius, 12 mm, below it), each within mm of the drawing.
    near(back.corners![0]!, { x: 60, y: 0, z: 60 }, 6);
    near(back.corners![1]!, { x: 200, y: 708, z: 160 }, 6);
    near(front.corners![0]!, { x: 60, y: 0, z: 930 }, 6);
    near(front.corners![1]!, { x: 200, y: 708, z: 830 }, 6);
    expect(back.corners![0]!.y).toBe(0);
    expect(back.corners![1]!.y).toBe(708);
    expect(back.snapped.map((s) => s.onto)).toContain('part top');
    expect(back.maxErrorMm!).toBeLessThan(10);
    // Part 8's language: named points and straight bars between them.
    expect(fit.answer.bars.map((bar) => [bar.id, bar.from, bar.to, bar.mirror])).toEqual([['front_leg', 'pt1_0', 'pt1_1', 'x'], ['back_leg', 'pt2_0', 'pt2_1', 'x']]);
    expect(fit.answer.refused).toBeUndefined();
  });

  it('a fitted camera projects the drawing\'s points where the independent projection puts them (within 2 of 1000)', () => {
    const fit = fitPhotoFrame(photoFrameAnswerOf(TABLE_PHOTO_FRAME_ANSWER)!, evidence());
    for (const photo of [0, 1, 2]) {
      const cam = fit.cameras.find((c) => c.photo === photo)!;
      for (const p of [{ x: 200, y: 720, z: 160 }, { x: 1740, y: 0, z: 930 }, { x: 900, y: 760, z: 495 }]) {
        const seen = tablePhotoPoint(photo, p);
        const at = projectPoint(cam, p);
        expect(Math.abs(at.X * 1000 - seen.x), `photo ${photo} x`).toBeLessThan(2);
        expect(Math.abs(at.Y * 1000 - seen.y), `photo ${photo} y`).toBeLessThan(2);
      }
    }
  });

  it('triangulation needs two photos from different directions and reports each photo\'s error in mm at the point\'s depth', () => {
    const fit = fitPhotoFrame(photoFrameAnswerOf(TABLE_PHOTO_FRAME_ANSWER)!, evidence());
    const [front, side] = [fit.cameras.find((c) => c.photo === 0)!, fit.cameras.find((c) => c.photo === 2)!];
    const seen = (photo: number, p: { x: number; y: number; z: number }) => { const q = tablePhotoPoint(photo, p); return { X: q.x / 1000, Y: q.y / 1000 }; };
    const p = { x: 200, y: 720, z: 160 };
    expect(triangulate([{ cam: front, seen: seen(0, p) }])).toBeNull();
    expect(triangulate([{ cam: front, seen: seen(0, p) }, { cam: { ...front, photo: 5 }, seen: seen(0, p) }])).toBeNull();
    const t = triangulate([{ cam: front, seen: seen(0, p) }, { cam: side, seen: seen(2, p) }])!;
    near(t.point, p, 6);
    expect(Math.max(...t.errors.map((e) => e.mm))).toBeLessThan(5);
    // The side photo puts the point 340 mm lower: the two photos cannot agree.
    const off = triangulate([{ cam: front, seen: seen(0, p) }, { cam: side, seen: seen(2, { ...p, y: 380 }) }])!;
    expect(Math.max(...off.errors.map((e) => e.mm))).toBeGreaterThan(54);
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
    const photos = (record as unknown as { photos: { cameras: { photo: number; fit: string; distanceMm: number; focalMm: number; rollDeg: number; cornerRmsMm: number }[]; toleranceMm: number } }).photos;
    expect(photos).toMatchObject({ toleranceMm: 54, cameras: [expect.objectContaining({ photo: 0, fit: 'CORNERS' }), expect.objectContaining({ photo: 1, fit: 'CORNERS' }), expect.objectContaining({ photo: 2, fit: 'CORNERS' })] });
    // Photo 0 stands 2.74 m from the box's centre.
    expect(Math.abs(photos.cameras[0]!.distanceMm - 2744)).toBeLessThan(60);
    // The check thread, given no scan, says UNMEASURED; the frame layer makes the row true from the record.
    const table = withFrameRows(tableOfRows([unmeasuredRow]), { record, framePresent: true });
    expect(table.rows.find((row) => row.code === 'FRAME_UNMEASURED')).toMatchObject({ level: 'OK', detail: { outcome: 'MEASURED', source: 'PHOTOS' } });
    expect(table.rows.find((row) => row.code === 'COUNT_DIFFERS')).toMatchObject({ level: 'OK', detail: { count: 0, counted: [] } });
    // A table without the row (a stand-in builder) gets it from the frame layer.
    expect(withFrameRows(tableOfRows([]), { record, framePresent: true }).rows.find((row) => row.code === 'FRAME_UNMEASURED')).toMatchObject({ level: 'OK' });
  });

  it('a good TWO-view answer (front and side only): the corners within mm, nothing to send back', () => {
    const two = {
      ...TABLE_PHOTO_FRAME_ANSWER,
      views: [TABLE_PHOTO_VIEWS[0]!, TABLE_PHOTO_VIEWS[2]!],
      bars: TABLE_PHOTO_FRAME_ANSWER.bars.map((bar) => ({ ...bar, traces: bar.traces.filter((trace) => trace.photo !== 1) })),
    };
    const assembly = assemblePhotoFrame(two, evidence(), TABLE_DRAFT, {});
    expect(assembly.fit.cameras.map((cam) => cam.photo)).toEqual([0, 2]);
    expect(assembly.fit.bars.map((bar) => [bar.bar, bar.photos, bar.refused])).toEqual([['front_leg', [0, 2], null], ['back_leg', [0, 2], null]]);
    near(assembly.fit.bars[1]!.corners![1]!, { x: 200, y: 708, z: 160 }, 6);
    near(assembly.fit.bars[0]!.corners![0]!, { x: 60, y: 0, z: 930 }, 6);
    expect(assembly).toMatchObject({ ok: true, buildable: true, oneView: false, floorContacts: 4, problems: [] });
  });

  it('a pm-5 answer (outlines, no corners) still assembles: FRONT and SIDE from their outlines place the legs within the tolerance', () => {
    const two = withoutCorners({
      ...TABLE_PHOTO_FRAME_ANSWER,
      views: [TABLE_PHOTO_VIEWS[0]!, TABLE_PHOTO_VIEWS[2]!],
      bars: TABLE_PHOTO_FRAME_ANSWER.bars.map((bar) => ({ ...bar, traces: bar.traces.filter((trace) => trace.photo !== 1) })),
    });
    const assembly = assemblePhotoFrame(two, evidence(), TABLE_DRAFT, {});
    expect(assembly.fit.cameras.map((cam) => [cam.photo, cam.fit, cam.yawDeg, cam.focalMm])).toEqual([[0, 'OUTLINE', 0, 26], [2, 'OUTLINE', -90, 26]]);
    expect(Math.abs(assembly.fit.cameras[0]!.pitchDeg - 25.6)).toBeLessThan(2);
    expect(assembly.fit.bars.every((bar) => bar.refused === null)).toBe(true);
    near(assembly.fit.bars[1]!.corners![1]!, { x: 200, y: 708, z: 160 }, 30);
    near(assembly.fit.bars[0]!.corners![0]!, { x: 60, y: 0, z: 930 }, 30);
    expect(assembly.buildable).toBe(true);
    // The diagonal of a pm-5 answer is fitted from its outline too (its yaw pulled towards 45°), never from the bars.
    const three = assemblePhotoFrame(withoutCorners(TABLE_PHOTO_FRAME_ANSWER), evidence(), TABLE_DRAFT, {});
    expect(three.fit.cameras.find((cam) => cam.photo === 1)).toMatchObject({ fit: 'OUTLINE', cornerRmsMm: null });
  });

  it('a rail between the two mirrored back legs ends on the traced leg and on its mirror twin: both ends joined, nothing sent back', () => {
    // At y = 360 the back leg passes (130, 360, 110); its twin (1670, 360, 110).
    const ends = [{ x: 130, y: 360, z: 110 }, { x: 1670, y: 360, z: 110 }];
    const rail = {
      id: 'back_rail', mirror: 'none', radius: null, straight: true, bends: [], fromMeets: 'bar back_leg', toMeets: 'bar back_leg', why: 'a rail between the back legs',
      traces: [0, 1, 2].map((photo) => ({ photo, points: ends.map((p) => tablePhotoPoint(photo, p)) })),
    };
    const assembly = assemblePhotoFrame({ ...TABLE_PHOTO_FRAME_ANSWER, bars: [...TABLE_PHOTO_FRAME_ANSWER.bars, rail] }, evidence(), TABLE_DRAFT, {});
    const fitted = assembly.fit.bars.find((bar) => bar.bar === 'back_rail')!;
    expect(fitted.refused).toBeNull();
    expect(fitted.corners![0]!.x).toBeLessThan(200);
    near(fitted.corners![1]!, { x: 1670, y: 360, z: 110 }, 8);
    expect(assembly.problems).toEqual([]);
    expect(assembly.connections.dangling).toEqual([]);
    expect(assembly.ok).toBe(true);
  });

  it('a U bar on each side (the db check\'s case): the fit agrees, four floor contacts, nothing to send back', () => {
    const assembly = assemblePhotoFrame(TABLE_PHOTO_U_ANSWER, evidence(), TABLE_DRAFT, {});
    expect(assembly.fit.cameras.find((cam) => cam.photo === 1)).toMatchObject({ fit: 'CORNERS', side: 'LEFT' });
    expect(assembly.fit.bars[0]).toMatchObject({ bar: 'side_u', refused: null, photos: [0, 1, 2] });
    expect(assembly.fit.bars[0]!.maxErrorMm!).toBeLessThan(10);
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
    expect(range.build.refused[0]!.why).toContain('not in pixels');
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
    expect(farAssembly.problems).toEqual(expect.arrayContaining([expect.stringMatching(/its to end is 7[12]\d mm from floor \(at most 54 mm/)]));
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

// ------------------------------------------------------------------------------- hand-held photos of a chair, 1 to 2 m away

/**
 * The first paid trial's case in synthetic form: a chair-sized box (820 × 700 × 800 mm) in three 3:4 portrait photos taken by
 * hand from 1.4 to 1.8 m, looking down 23 to 38°, with a little roll and lenses 10 % either side of the 26 mm prior. A bent
 * leg (three corners) and a straight low rail, nothing snapped (no end names what it meets).
 */
describe('part 8b: hand-held perspective photos of a chair (synthetic)', () => {
  const chair = { width: 820, depth: 700, height: 800 };
  const aspect = 0.75;
  const target = { x: 410, y: 350, z: 350 };
  const cameras: FixtureCamera[] = [
    // FRONT: 1.61 m, pitch 29.7°, yaw 0.8°, a 23.4 mm lens (−10 %).
    { eye: { x: 430, y: 1150, z: 1750 }, target, focalMm: 23.4, rollDeg: 0 },
    // DIAGONAL_LEFT: 1.80 m, pitch 38°, yaw −45°, 28.6 mm (+10 %), roll −3°.
    { eye: { x: -590, y: 1455, z: 1350 }, target, focalMm: 28.6, rollDeg: -3 },
    // SIDE from the right: 1.41 m, pitch 22.9°, yaw +90°, 26 mm, roll 1.5°.
    { eye: { x: 1710, y: 900, z: 350 }, target, focalMm: 26, rollDeg: 1.5 },
  ];
  const truth = { pitch: [29.7, 38, 22.9], yaw: [0.8, -45, 90] };
  const leg = [{ x: 120, y: 0, z: 600 }, { x: 200, y: 380, z: 520 }, { x: 250, y: 700, z: 120 }];
  const rail = [{ x: 120, y: 150, z: 600 }, { x: 700, y: 150, z: 600 }];
  const traceOf = (points: typeof leg, photos = [0, 1, 2]) => photos.map((photo) => ({ photo, points: points.map((p) => lookAtPoint(cameras[photo]!, p, aspect)) }));
  const bar = (id: string, points: typeof leg, traces = traceOf(points)) => ({ id, mirror: 'none', radius: null, straight: points.length === 2, bends: points.slice(1, -1).map(() => null), fromMeets: '', toMeets: '', traces, why: id });
  const answerOf = (bars: ReturnType<typeof bar>[], sides = ['NONE', 'LEFT', 'RIGHT']) => ({
    topology: 'a bent leg and a low rail', questions: [], uncertain: [], bars,
    views: cameras.map((cam, photo) => lookAtView(photo, sides[photo]!, cam, chair, aspect)),
  });
  const chairBox = { width: 820, depth: 700, height: 800 };
  const chairEvidence = (slots = ['FRONT', 'DIAGONAL_LEFT', 'SIDE']) =>
    photoFrameEvidenceOf(TABLE_DRAFT, chairBox, photoFrameViewsOf({ slots, frames: slots.map(() => ({ width: 960, height: 1280 })) }, [0, 1, 2]))!;

  it('every trace and box corner of the case is inside the photo (the case is a fair one)', () => {
    const answer = answerOf([bar('leg', leg), bar('rail', rail)]);
    const values = [...answer.bars.flatMap((b) => b.traces.flatMap((t) => t.points)), ...answer.views.flatMap((v) => v.corners)].flatMap((p) => [p.x, p.y]);
    expect(Math.min(...values)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...values)).toBeLessThanOrEqual(1000);
  });

  it('pitch, roll, yaw and the lens are recovered from the corners; the bars are placed within the tolerance of the drawing', () => {
    const fit = fitPhotoFrame(photoFrameAnswerOf(answerOf([bar('leg', leg), bar('rail', rail)]))!, chairEvidence());
    expect(fit.unfit).toEqual([]);
    expect(fit.lines).toEqual([]);
    for (const [photo, cam] of fit.cameras.map((c) => [c.photo, c] as const)) {
      expect(Math.abs(cam.pitchDeg - truth.pitch[photo]!), `photo ${photo} pitch ${cam.pitchDeg}`).toBeLessThan(1.5);
      expect(Math.abs(cam.yawDeg - truth.yaw[photo]!), `photo ${photo} yaw ${cam.yawDeg}`).toBeLessThan(1.5);
      expect(cam.fit).toBe('CORNERS');
    }
    expect(Math.abs(Math.abs(fit.cameras.find((c) => c.photo === 1)!.rollDeg) - 3)).toBeLessThan(1);
    const tol = photoFrameToleranceMm(chairBox);
    for (const [index, points] of [leg, rail].entries()) {
      const placed = fit.bars[index]!;
      expect(placed.refused, placed.bar).toBeNull();
      expect(placed.maxErrorMm!).toBeLessThan(tol / 2);
      placed.corners!.forEach((p, k) => near(p, points[k]!, 12));
    }
  });

  it('box corners placed by eye (each off by up to 12 of 1000, a fixed pattern) still give cameras that place the bars within the tolerance', () => {
    const answer = answerOf([bar('leg', leg), bar('rail', rail)]);
    const wobble = [[9, -6], [-12, 4], [5, 11], [-7, -10], [12, 3], [-4, 8], [6, -12], [-10, -5]];
    const noisy = { ...answer, views: answer.views.map((view) => ({ ...view, corners: view.corners.map((p, i) => ({ name: p.name, x: p.x + wobble[(i + view.photo) % 8]![0]!, y: p.y + wobble[(i + 3 * view.photo) % 8]![1]! })) })) };
    const fit = fitPhotoFrame(photoFrameAnswerOf(noisy)!, chairEvidence());
    expect(fit.unfit).toEqual([]);
    expect(fit.cameras.every((cam) => Math.abs(cam.pitchDeg - truth.pitch[cam.photo]!) < 2.5 && Math.abs(cam.yawDeg - truth.yaw[cam.photo]!) < 2.5)).toBe(true);
    for (const [index, points] of [leg, rail].entries()) {
      expect(fit.bars[index]!.refused).toBeNull();
      expect(fit.bars[index]!.maxErrorMm!).toBeLessThan(photoFrameToleranceMm(chairBox));
      fit.bars[index]!.corners!.forEach((p, k) => near(p, points[k]!, 20));
    }
  });

  it('the same answer at 1 m (wide-angle distortion of the box at its strongest) still places the bars', () => {
    const close = cameras.map((cam) => ({ ...cam, eye: { x: target.x + (cam.eye.x - target.x) * 0.62, y: target.y + (cam.eye.y - target.y) * 0.62, z: target.z + (cam.eye.z - target.z) * 0.62 } }));
    const answer = {
      ...answerOf([]),
      views: close.map((cam, photo) => lookAtView(photo, ['NONE', 'LEFT', 'RIGHT'][photo]!, cam, chair, aspect)),
      bars: [leg, rail].map((points, i) => bar(i ? 'rail' : 'leg', points, [0, 1, 2].map((photo) => ({ photo, points: points.map((p) => lookAtPoint(close[photo]!, p, aspect)) })))),
    };
    const fit = fitPhotoFrame(photoFrameAnswerOf(answer)!, chairEvidence());
    expect(fit.cameras.map((c) => Math.round(Math.hypot(c.at.x - 410, c.at.y - 400, c.at.z - 350) / 100) / 10).every((m) => m >= 0.8 && m <= 1.2)).toBe(true);
    expect(fit.bars.map((b) => b.refused)).toEqual([null, null]);
    fit.bars[0]!.corners!.forEach((p, k) => near(p, leg[k]!, 12));
  });

  it('a photo whose slot is wrong (a front photo filed as SIDE) is not fitted, and a bar seen in it and one other is ONE_VIEW', () => {
    const answer = answerOf([bar('leg', leg, traceOf(leg, [0, 1]))]);
    const fit = fitPhotoFrame(photoFrameAnswerOf(answer)!, chairEvidence(['SIDE', 'DIAGONAL_LEFT', 'FRONT']));
    expect(fit.unfit).toEqual(expect.arrayContaining([0]));
    expect(fit.lines.join('\n')).toMatch(/photo 0: its box corners put the camera at \d+° round from the front, which is not a side photo/);
    expect(fit.bars[0]!.refused).toBe('ONE_VIEW');
  });

  it('a trace filed under the wrong photo, and traces of another bar, are refused VIEWS_DISAGREE', () => {
    const swapped = traceOf(leg).map((trace) => (trace.photo === 1 ? { ...trace, photo: 2 } : trace.photo === 2 ? { ...trace, photo: 1 } : trace));
    const wrongPhoto = fitPhotoFrame(photoFrameAnswerOf(answerOf([bar('leg', leg, swapped)]))!, chairEvidence());
    expect(wrongPhoto.bars[0]!.refused).toBe('VIEWS_DISAGREE');
    const mixed = [...traceOf(leg, [0, 2]), ...traceOf([rail[0]!, { x: 500, y: 150, z: 600 }, rail[1]!], [1])];
    const otherBar = fitPhotoFrame(photoFrameAnswerOf(answerOf([bar('leg', leg, mixed)]))!, chairEvidence());
    expect(otherBar.bars[0]!.refused).toBe('VIEWS_DISAGREE');
    expect(otherBar.bars[0]!.maxErrorMm!).toBeGreaterThan(photoFrameToleranceMm(chairBox));
  });

  it('a side photo whose side is named wrong (the trial\'s fix said LEFT for a photo of the right side): the corners fix the camera, the contradiction is told', () => {
    const fit = fitPhotoFrame(photoFrameAnswerOf(answerOf([bar('leg', leg), bar('rail', rail)], ['NONE', 'LEFT', 'LEFT']))!, chairEvidence());
    expect(fit.unfit).toEqual([]);
    expect(fit.cameras.find((c) => c.photo === 2)).toMatchObject({ fit: 'CORNERS', side: 'LEFT' });
    expect(Math.abs(fit.cameras.find((c) => c.photo === 2)!.yawDeg - 90)).toBeLessThan(1.5);
    expect(fit.lines).toEqual([expect.stringMatching(/^photo 2: you said it shows the left side, but its box corners put the camera on the right side \(90° round from the front\)/)]);
    expect(fit.bars.map((b) => b.refused)).toEqual([null, null]);
  });

  it('box corners named left for right in one photo do not give that photo a camera on the wrong side silently', () => {
    const answer = answerOf([bar('leg', leg), bar('rail', rail)]);
    const swap = (name: string) => (name.startsWith('left') ? name.replace('left', 'right') : name.replace('right', 'left'));
    const mislabelled = { ...answer, views: answer.views.map((view) => (view.photo === 1 ? { ...view, corners: view.corners.map((p) => ({ ...p, name: swap(p.name) })) } : view)) };
    const fit = fitPhotoFrame(photoFrameAnswerOf(mislabelled)!, chairEvidence());
    // Either the photo is not fitted, or the camera it gets contradicts its slot's side and is told; never a quiet camera.
    const told = fit.unfit.includes(1) || fit.lines.some((line) => line.startsWith('photo 1:'));
    expect(told).toBe(true);
  });
});
