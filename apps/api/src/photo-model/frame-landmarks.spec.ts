import { describe, expect, it } from 'vitest';
import { lookAtPoint, TABLE_DRAFT, TABLE_SIZE } from './__fixtures__/frame-fixtures';
import {
  chairAnswer, chairCamerasAt, chairRailEnds, CHAIR_ASPECT, CHAIR_BOX, CHAIR_CAMERAS, CHAIR_DECLARED, CHAIR_FRONT_BEND, CHAIR_POINTS, CHAIR_SLOTS, CHAIR_VISIBLE, hoopPoint,
  TABLE_LANDMARK_ANSWER, type ChairOptions,
} from './__fixtures__/landmark-fixtures';
import { boxMmOf } from './frame-layer';
import { landmarksOf, marksOf } from './frame-landmarks';
import {
  assemblePhotoFrame, fitPhotoFrame, mergePhotoFrameFix, photoFrameAnswerOf, photoFrameEvidenceOf, photoFrameNoneOf, photoFrameRecordOf, photoFrameToleranceMm, photoFrameViewsOf,
  sentSizeOf, type PhotoFit,
} from './frame-photos';
import { PHOTO_FRAME_SCHEMA, photoFrameTask } from './prompts';

/**
 * OC-10a part 8b, pm-7 (plan rule 36): the cameras solved from points that exist in the photos. The observations are made by
 * the fixtures' independent look-at projection (`lookAtPoint`) and rounded as the model writes them; a fixed pattern of errors
 * up to 12 of 1000 stands for marks placed by eye. No model call.
 */
const chairEvidence = (slots: readonly string[] = CHAIR_SLOTS) =>
  photoFrameEvidenceOf(TABLE_DRAFT, CHAIR_BOX, photoFrameViewsOf({ slots, frames: slots.map(() => ({ width: 960, height: 1280 })) }, slots.map((_s, i) => i)))!;
const tol = photoFrameToleranceMm(CHAIR_BOX);
const fitOf = (options: ChairOptions = {}, answer: object = chairAnswer(options)) => fitPhotoFrame(photoFrameAnswerOf(answer)!, chairEvidence());
const gap = (a: { x: number; y: number; z: number }, b: { x: number; y: number; z: number }) => Math.hypot(a.x - b.x, a.y - b.y, a.z - b.z);

/** Each bar's largest distance (mm) from the drawing: the front leg, the back leg, the rail (its ends as traced). */
function barMisses(fit: PhotoFit, points = CHAIR_POINTS): Record<string, number | null> {
  const truth: Record<string, { x: number; y: number; z: number }[]> = {
    front_leg: [points.fl!, CHAIR_FRONT_BEND, points.j_front_left!], back_leg: [points.bl!, points.j_back_left!], side_rail: chairRailEnds(points),
  };
  return Object.fromEntries(fit.bars.map((bar) => [bar.bar, bar.corners ? Math.max(...bar.corners.map((c, k) => gap(c, truth[bar.bar]![k]!))) : null]));
}

describe('pm-7: the answer and the schema', () => {
  it('the schema: points named once with their kind, twin, faces and rough place; marks per photo; bar ends at points; at most 4 union types', () => {
    const props = PHOTO_FRAME_SCHEMA.properties as Record<string, { items?: { required?: string[]; properties?: Record<string, { enum?: string[]; items?: { required?: string[]; enum?: string[] } }> } }>;
    expect(PHOTO_FRAME_SCHEMA.required).toEqual(['topology', 'points', 'views', 'bars', 'questions', 'uncertain']);
    expect(props.points!.items!.required).toEqual(['name', 'kind', 'twin', 'touches', 'leftRight', 'frontBack', 'what']);
    expect(props.points!.items!.properties!.kind!.enum).toEqual(['FOOT', 'JOINT', 'POINT']);
    expect(props.points!.items!.properties!.touches!.items!.enum).toEqual(['top', 'left', 'right', 'front', 'back']);
    expect(props.views!.items!.required).toEqual(['photo', 'marks']);
    expect(props.views!.items!.properties!.marks!.items!.required).toEqual(['point', 'x', 'y']);
    expect(props.bars!.items!.required).toEqual(['id', 'mirror', 'radius', 'straight', 'bends', 'from', 'to', 'fromMeets', 'toMeets', 'traces', 'why']);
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
  });

  it('points and marks are read leniently: names compared as lower-case words, the first of each name counts, unknown faces left out', () => {
    expect(landmarksOf([{ name: 'Front Left Foot', kind: 'FOOT', twin: 'front-right-foot', touches: ['front', 'up', 'front'], leftRight: 'LEFT', frontBack: 'FRONT', what: 'x' }, { name: 'front_left_foot', kind: 'JOINT' }, { name: '' }]))
      .toEqual([{ name: 'front_left_foot', kind: 'FOOT', twin: 'front_right_foot', touches: ['front'], leftRight: 'LEFT', frontBack: 'FRONT', what: 'x' }]);
    expect(marksOf([{ point: 'FL', x: 1, y: 2 }, { point: 'fl', x: 5, y: 5 }, { point: 'b', x: 'x', y: 1 }])).toEqual([{ point: 'fl', at: { x: 1, y: 2 } }]);
  });
});

describe('pm-7: the round open chair (hoop on four legs), hand-held photos 1 to 2 m', () => {
  it('the case is a fair one: every mark and trace inside the photo, each point in two or three photos', () => {
    const answer = chairAnswer();
    const values = [...answer.views.flatMap((v) => v.marks), ...answer.bars.flatMap((b) => b.traces.flatMap((t) => t.points))].flatMap((p) => [p.x, p.y]);
    expect(Math.min(...values)).toBeGreaterThanOrEqual(0);
    expect(Math.max(...values)).toBeLessThanOrEqual(1000);
    for (const name of Object.keys(CHAIR_POINTS)) expect(CHAIR_VISIBLE.filter((list) => list.includes(name)).length, name).toBeGreaterThanOrEqual(2);
  });

  it('exact marks: the cameras, every point within 5 mm and every bar within 5 mm of the drawing; nothing refused, nothing told', () => {
    const fit = fitOf();
    expect(fit.unfit).toEqual([]);
    expect(fit.lines).toEqual([]);
    expect(fit.solve!.anchors).toEqual(['size: top', 'across: twins', 'depth: faces', 'turn: twins']);
    expect(fit.solve!.redundancy).toBeGreaterThanOrEqual(6);
    const truth = [{ yaw: 0.7, pitch: 29.7 }, { yaw: -45, pitch: 38 }, { yaw: 90, pitch: 22.9 }];
    for (const cam of fit.cameras) {
      expect(cam.fit).toBe('LANDMARKS');
      expect(Math.abs(cam.yawDeg - truth[cam.photo]!.yaw), `photo ${cam.photo} yaw`).toBeLessThan(1);
      expect(Math.abs(cam.pitchDeg - truth[cam.photo]!.pitch), `photo ${cam.photo} pitch`).toBeLessThan(1);
      expect(cam.cornerRmsMm!).toBeLessThan(3);
    }
    for (const p of fit.solve!.points) expect(gap(p.at!, CHAIR_POINTS[p.name]!), p.name).toBeLessThan(5);
    expect(fit.bars.map((bar) => bar.refused)).toEqual([null, null, null]);
    for (const [bar, miss] of Object.entries(barMisses(fit))) expect(miss!, bar).toBeLessThan(5);
    // The ends at points are the points; the floor is y = 0 exactly.
    expect(fit.bars[0]!.corners![0]).toEqual(fit.solve!.points.find((p) => p.name === 'fl')!.at);
    expect(fit.bars[1]!.corners![0]!.y).toBe(0);
  });

  it('at 1 m and at 2 m, exact marks: every bar within 6 mm', () => {
    for (const scale of [0.62, 1.25]) {
      const fit = fitOf({ cameras: chairCamerasAt(scale) });
      expect(fit.unfit, `scale ${scale}`).toEqual([]);
      for (const [bar, miss] of Object.entries(barMisses(fit))) expect(miss!, `${bar} at ${scale}`).toBeLessThan(6);
    }
  });

  it('marks and traces off by up to 12 of 1000 (1.0 to 1.6 m), and up to 10 of 1000 at 2 m: no photo or bar refused, every bar within the tolerance (30 mm)', () => {
    for (const [scale, noise] of [[0.62, 12], [1, 12], [1.25, 10]] as const) {
      const fit = fitOf({ cameras: chairCamerasAt(scale), noise });
      expect(fit.unfit, `scale ${scale}`).toEqual([]);
      expect(fit.bars.map((bar) => bar.refused), `scale ${scale}`).toEqual([null, null, null]);
      for (const [bar, miss] of Object.entries(barMisses(fit))) expect(miss!, `${bar} at ${scale}, noise ${noise}`).toBeLessThan(tol);
      for (const bar of fit.bars) expect(bar.maxErrorMm!).toBeLessThanOrEqual(tol);
    }
  });

  it('at 2 m with 12 of 1000 a mark is about 32 mm: points over the tolerance are refused, never placed quietly', () => {
    const fit = fitOf({ cameras: chairCamerasAt(1.25), noise: 12 });
    const refused = fit.solve!.points.filter((p) => p.refused === 'VIEWS_DISAGREE');
    expect(refused.length).toBeGreaterThan(0);
    for (const p of refused) expect(p.why).toMatch(/the photos disagree on point \w+ by up to 3\d mm/);
    for (const bar of fit.bars) if (bar.corners) for (const [name, miss] of Object.entries(barMisses(fit))) if (miss !== null) expect(miss, name).toBeLessThan(tol);
  });

  it('feet far from the rough places the answer gives (the start of the solve) are still found', () => {
    const points = { ...CHAIR_POINTS, fl: { x: 260, y: 0, z: 700 }, fr: { x: 560, y: 0, z: 700 }, bl: { x: 250, y: 0, z: 200 }, br: { x: 570, y: 0, z: 200 } };
    const fit = fitOf({ points });
    expect(fit.unfit).toEqual([]);
    for (const p of fit.solve!.points) expect(gap(p.at!, points[p.name as keyof typeof points]!), p.name).toBeLessThan(5);
  });

  it('a 40 mm photo among 26 mm ones (a zoomed shot from 2.4 m): the bars still within 12 mm', () => {
    const cameras = CHAIR_CAMERAS.map((cam, i) => (i === 1 ? { ...cam, focalMm: 40, eye: { x: 410 + (cam.eye.x - 410) * 1.5, y: 350 + (cam.eye.y - 350) * 1.5, z: 350 + (cam.eye.z - 350) * 1.5 } } : cam));
    const fit = fitOf({ cameras });
    expect(fit.unfit).toEqual([]);
    for (const [bar, miss] of Object.entries(barMisses(fit))) expect(miss!, bar).toBeLessThan(12);
  });
});

describe('pm-7: what is refused, never placed quietly', () => {
  it('front feet named left for right in one photo: that photo is not fitted or the feet are refused; no bar is placed off the drawing', () => {
    const answer = chairAnswer();
    const swapped = { ...answer, views: answer.views.map((v) => (v.photo === 1 ? { ...v, marks: v.marks.map((m) => ({ ...m, point: m.point === 'fl' ? 'fr' : m.point === 'fr' ? 'fl' : m.point })) } : v)) };
    const fit = fitOf({}, swapped);
    const told = fit.unfit.includes(1) || fit.solve!.points.some((p) => (p.name === 'fl' || p.name === 'fr') && p.refused !== null);
    expect(told).toBe(true);
    expect(fit.lines.join('\n')).toMatch(/photo 1|point f[lr]/);
    for (const [bar, miss] of Object.entries(barMisses(fit))) if (miss !== null) expect(miss, bar).toBeLessThan(tol);
  });

  it('one name used for two different points (the back joint marked as the front one in a photo): that point is refused VIEWS_DISAGREE, and the bar on it too', () => {
    const answer = chairAnswer();
    const at = lookAtPoint(CHAIR_CAMERAS[1]!, CHAIR_POINTS.j_back_left!, CHAIR_ASPECT);
    const confused = { ...answer, views: answer.views.map((v) => (v.photo === 1 ? { ...v, marks: v.marks.map((m) => (m.point === 'j_front_left' ? { ...m, ...at } : m)) } : v)) };
    const fit = fitOf({}, confused);
    const point = fit.solve!.points.find((p) => p.name === 'j_front_left')!;
    const photoOut = fit.unfit.includes(1);
    expect(point.refused === 'VIEWS_DISAGREE' || photoOut).toBe(true);
    if (!photoOut) {
      expect(point.why).toMatch(/the photos disagree on point j_front_left by up to \d+ mm/);
      expect(fit.bars.find((b) => b.bar === 'front_leg')!.refused).toBe('VIEWS_DISAGREE');
    }
    for (const [bar, miss] of Object.entries(barMisses(fit))) if (miss !== null) expect(miss, bar).toBeLessThan(tol);
  });

  it('a photo with fewer than four marks is not fitted, with its reason; a bar traced there and in one other photo is ONE_VIEW', () => {
    const answer = chairAnswer();
    const few = { ...answer, views: answer.views.map((v) => (v.photo === 2 ? { ...v, marks: v.marks.slice(0, 3) } : v)) };
    const fit = fitOf({}, few);
    expect(fit.unfit).toEqual([2]);
    expect(fit.lines.join('\n')).toMatch(/photo 2: it marks 3 points that another fitted photo marks too/);
    expect(fit.bars.find((b) => b.bar === 'back_leg')!.refused).toBe('ONE_VIEW');
  });

  it('nothing fixes the size (no point at the top or on two opposite faces): no camera, the reason told, every bar ONE_VIEW', () => {
    const declared = CHAIR_DECLARED.map((p) => ({ ...p, touches: [] }));
    const fit = fitOf({ declared });
    expect(fit.cameras).toEqual([]);
    expect(fit.lines.join('\n')).toContain('no marked point fixes the size');
    expect(fit.bars.map((b) => b.refused)).toEqual(['ONE_VIEW', 'ONE_VIEW', 'ONE_VIEW']);
  });

  it('nothing fixes the depth (no point on the front or back face): nothing solved, never centred by a guess; marks without points are told', () => {
    const declared = CHAIR_DECLARED.map((p) => ({ ...p, touches: p.touches.filter((face) => face === 'top') }));
    const fit = fitOf({ declared });
    expect(fit.cameras).toEqual([]);
    expect(fit.lines.join('\n')).toContain('nothing marked fixes the frame in depth');
    const assembly = assemblePhotoFrame(chairAnswer({ declared }), chairEvidence(), TABLE_DRAFT, {});
    expect(photoFrameNoneOf(assembly)).toBe('ONE_VIEW');
    // An answer with marks and no points goes the pm-7 way and is told so (not asked for an outline it no longer gives).
    const noPoints = fitOf({}, { ...chairAnswer(), points: [] });
    expect(noPoints.cameras).toEqual([]);
    expect(noPoints.lines.join('\n')).toContain('which is not one of your points');
  });

  it('a hoop\'s top marked where each photo shows the hoop highest (a silhouette point, not a fixed one) is told or refused, never trusted', () => {
    const answer = chairAnswer();
    const samples = Array.from({ length: 721 }, (_v, i) => hoopPoint(i / 2));
    const silhouette = { ...answer, views: answer.views.map((v) => ({ ...v, marks: v.marks.map((m) => {
      if (m.point !== 'hoop_top') return m;
      const top = samples.map((p) => lookAtPoint(CHAIR_CAMERAS[v.photo]!, p, CHAIR_ASPECT)).reduce((a, b) => (b.y < a.y ? b : a));
      return { ...m, ...top };
    }) })) };
    const fit = fitOf({}, silhouette);
    // The diagonal photo's highest hoop point is about 110 mm along the hoop from the top in the middle: refused, and with it
    // the only point at the top, so nothing fixes the size and no frame is measured (the fix is told both).
    expect(fit.solve!.points.find((p) => p.name === 'hoop_top')).toMatchObject({ refused: 'VIEWS_DISAGREE', why: expect.stringMatching(/by up to 1\d\d mm/) });
    expect(fit.cameras).toEqual([]);
    expect(fit.lines.join('\n')).toContain('no marked point fixes the size');
  });

  it('a mark outside 0..1000 refuses its point (not in pixels); a mark of an unknown point is told', () => {
    const answer = chairAnswer();
    const bad = { ...answer, views: answer.views.map((v) => (v.photo === 0 ? { ...v, marks: [...v.marks.map((m) => (m.point === 'hoop_front' ? { ...m, y: 1240 } : m)), { point: 'ghost', x: 5, y: 5 }] } : v)) };
    const fit = fitOf({}, bad);
    expect(fit.solve!.points.find((p) => p.name === 'hoop_front')).toMatchObject({ refused: 'TRACE_INVALID', why: expect.stringContaining('not in pixels') });
    expect(fit.lines.join('\n')).toContain('photo 0 marks "ghost", which is not one of your points');
  });

  it('a trace whose end is far from the point it names is refused VIEWS_DISAGREE; an end naming an unknown point is TRACE_INVALID', () => {
    const answer = chairAnswer();
    const far = { ...answer, bars: answer.bars.map((b) => (b.id === 'back_leg' ? { ...b, traces: b.traces.map((t) => ({ ...t, points: [{ x: t.points[0]!.x + 120, y: t.points[0]!.y }, t.points[1]!] })) } : b)) };
    const fit = fitOf({}, far);
    expect(fit.bars.find((b) => b.bar === 'back_leg')).toMatchObject({ refused: 'VIEWS_DISAGREE' });
    const unknown = { ...answer, bars: answer.bars.map((b) => (b.id === 'back_leg' ? { ...b, from: 'nowhere' } : b)) };
    expect(fitOf({}, unknown).bars.find((b) => b.bar === 'back_leg')).toMatchObject({ refused: 'TRACE_INVALID' });
  });

  it('points that cannot be at once where their kind and faces say (a foot at the top) are refused TRACE_INVALID', () => {
    const declared = CHAIR_DECLARED.map((p) => (p.name === 'bl' ? { ...p, touches: ['top'] } : p));
    const fit = fitOf({ declared });
    expect(fit.solve!.points.find((p) => p.name === 'bl')).toMatchObject({ refused: 'TRACE_INVALID' });
    expect(fit.bars.find((b) => b.bar === 'back_leg')!.refused).toBe('TRACE_INVALID');
  });
});

describe('pm-7: the assembly and the record', () => {
  const tableEvidence = () => photoFrameEvidenceOf(TABLE_DRAFT, boxMmOf(TABLE_SIZE), photoFrameViewsOf({ slots: ['FRONT', 'DIAGONAL_LEFT', 'SIDE', 'CLOSEUP'], frames: [0, 1, 2, 3].map(() => ({ width: 64, height: 64 })) }, [0, 1, 2, 3]))!;

  it('the table from its feet, leg tops and top corners: built, every end held, four floor contacts, nothing to send back; the record keeps the points', () => {
    const assembly = assemblePhotoFrame(TABLE_LANDMARK_ANSWER, tableEvidence(), TABLE_DRAFT, { legs: 4 });
    expect(assembly.fit.unfit).toEqual([]);
    expect(assembly).toMatchObject({ ok: true, buildable: true, oneView: false, floorContacts: 4, problems: [] });
    expect(assembly.connections.dangling).toEqual([]);
    const record = photoFrameRecordOf(assembly, tableEvidence(), false, 4) as unknown as { photos: { cameras: { fit: string }[]; landmarks: { point: string; refused: unknown }[]; redundancy: number; anchors: string[] } };
    expect(record.photos.cameras.every((cam) => cam.fit === 'LANDMARKS')).toBe(true);
    expect(record.photos.landmarks).toHaveLength(12);
    expect(record.photos.landmarks.every((p) => p.refused === null)).toBe(true);
    expect(record.photos.anchors[0]).toBe('size: top');
    expect(record.photos.redundancy).toBeGreaterThan(6);
  });

  it('the feet the answer names are held to the stated legs', () => {
    const assembly = assemblePhotoFrame(TABLE_LANDMARK_ANSWER, tableEvidence(), TABLE_DRAFT, { legs: 3 });
    expect(assembly.problems).toEqual(expect.arrayContaining(['your points name 4 feet; the stated count of legs is exactly 3: name every foot that stands on the floor once']));
    expect(assembly.ok).toBe(false);
  });

  it('a round chair answer assembles to bars on the solved points (a stand-in draft: the frame replaces its leg)', () => {
    const assembly = assemblePhotoFrame(chairAnswer({ noise: 8 }), chairEvidence(), TABLE_DRAFT, { legs: 4 });
    expect(assembly.fit.bars.map((b) => b.refused)).toEqual([null, null, null]);
    expect(assembly.floorContacts).toBe(4);
    expect(assembly.buildable).toBe(true);
    expect(photoFrameNoneOf(assembly)).toBeNull();
  });
});

describe('pm-8: the units of a portrait photo (the pm-7 trial wrote y in the width\'s units, up to 1150 on 960 × 1280 photos)', () => {
  it('the task gives each photo\'s pixel size and the rule per axis, with a worked example', () => {
    const text = photoFrameTask({
      product: { name: 'Corta', category: 'sandalye', width: 0.82, depth: 0.7, height: 0.8 },
      views: [{ photo: 0, slot: 'FRONT', width: 960, height: 1280 }, { photo: 1, slot: 'DIAGONAL_LEFT', width: 1280, height: 960 }],
      supports: [], currentFrame: [], toleranceMm: 30, points: [], earlier: [], answers: [], counts: [],
    });
    expect(text).toContain('- Photo 0: the front, straight on; 960 × 1280 pixels (portrait, taller than wide): x = 1000 × pixels from the left / 960, y = 1000 × pixels from the top / 1280; a point 640 pixels down is y = 500');
    expect(text).toContain('- Photo 1: from the front left corner; 1280 × 960 pixels (landscape, wider than tall)');
    expect(sentSizeOf({ width: 3024, height: 4032 }, 1280)).toEqual({ width: 960, height: 1280 });
    expect(sentSizeOf({ width: 600, height: 800 }, 1280)).toEqual({ width: 600, height: 800 });
  });

  it('marks and traces in one unit for both axes on portrait photos: the photos are told plainly, no bar is placed off the drawing; the same marks per axis solve', () => {
    const answer = chairAnswer();
    const uniform = (y: number) => Math.round(y / CHAIR_ASPECT);
    const scaled = {
      ...answer,
      views: answer.views.map((v) => ({ ...v, marks: v.marks.map((m) => ({ ...m, y: uniform(m.y) })) })),
      bars: answer.bars.map((b) => ({ ...b, traces: b.traces.map((t) => ({ ...t, points: t.points.map((p) => ({ ...p, y: uniform(p.y) })) })) })),
    };
    const fit = fitOf({}, scaled);
    expect(fit.lines.join('\n')).toMatch(/photo \d's marks reach y = 1\d\d\d: y runs from 0 to 1000 over the photo's height, not in the units of its width/);
    for (const [bar, miss] of Object.entries(barMisses(fit))) if (miss !== null) expect(miss, bar).toBeLessThan(tol);
    // Read back per axis (y × width / height), the answer solves as the fixture does.
    const back = { ...scaled, views: scaled.views.map((v) => ({ ...v, marks: v.marks.map((m) => ({ ...m, y: Math.round(m.y * CHAIR_ASPECT) })) })), bars: scaled.bars.map((b) => ({ ...b, traces: b.traces.map((t) => ({ ...t, points: t.points.map((p) => ({ ...p, y: Math.round(p.y * CHAIR_ASPECT) })) })) })) };
    const solved = fitOf({}, back);
    expect(solved.unfit).toEqual([]);
    expect(solved.bars.map((b) => b.refused)).toEqual([null, null, null]);
  });
});

describe('pm-7: the frame fix answers with what it changes', () => {
  const first = chairAnswer() as unknown as Record<string, unknown>;

  it('a point given again replaces the point and all its marks; a photo given again replaces all its marks; a bar replaces the bar of its id in place', () => {
    const patch = {
      topology: '', points: [{ ...CHAIR_DECLARED[8], what: 'moved' }],
      views: [{ photo: 0, marks: [{ point: 'hoop_top', x: 500, y: 100 }, { point: 'fl', x: 11, y: 12 }] }],
      bars: [{ id: 'back_leg', traces: [] }, { id: 'new_rail', traces: [] }], questions: [], uncertain: ['the hub is guessed'],
    };
    const merged = mergePhotoFrameFix(first, patch) as { topology: string; points: { name: string; what: string }[]; views: { photo: number; marks: { point: string; x: number }[] }[]; bars: { id: string; traces: unknown[] }[]; uncertain: string[] };
    expect(merged.topology).toBe(first.topology);
    expect(merged.points.map((p) => p.name)).toEqual(CHAIR_DECLARED.map((p) => p.name));
    expect(merged.points.find((p) => p.name === 'hoop_top')!.what).toBe('moved');
    // hoop_top was given again: its marks are the fix's only (photo 0), gone from photos 1 and 2.
    expect(merged.views.map((v) => v.marks.filter((m) => m.point === 'hoop_top').length)).toEqual([1, 0, 0]);
    // Photo 0 was given again: its marks are exactly the fix's; photos 1 and 2 keep theirs (but hoop_top's).
    expect(merged.views[0]!.marks).toEqual([{ point: 'hoop_top', x: 500, y: 100 }, { point: 'fl', x: 11, y: 12 }]);
    expect(merged.views[1]!.marks.length).toBe((first.views as { marks: unknown[] }[])[1]!.marks.length - 1);
    expect(merged.bars.map((b) => b.id)).toEqual(['front_leg', 'back_leg', 'side_rail', 'new_rail']);
    expect(merged.bars[1]!.traces).toEqual([]);
    expect(merged.uncertain).toEqual(['the hub is guessed']);
  });

  it('a whole answer given again merges to itself (a fix that rewrites everything still reads)', () => {
    const again = mergePhotoFrameFix(first, first);
    expect(photoFrameAnswerOf(again)).toEqual(photoFrameAnswerOf(first));
  });
});
