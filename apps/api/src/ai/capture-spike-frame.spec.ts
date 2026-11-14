import { describe, expect, it } from 'vitest';
import { barsToCylinders, frameAnswerOf, frameStyle, hoopLandmarks, hoopOf, landmarkMapSvg, replaceFrame, resolvePoint, ringPoint, scanLandmarks, type Landmark, type ScanMeasureJson } from '../../test/live/capture/frame';
import { FRAME_CHECK_SCHEMA, FRAME_SCHEMA, frameCheckTask, frameTask, type ProductFacts } from '../../test/live/capture/prompts';

/**
 * OC-11: the frame layer of the capture spike's frame mode: landmarks, points written as a landmark plus an offset,
 * bars turned into cylinders and put in a draft in place of its frame. No network.
 */
const BOX = { width: 820, depth: 700, height: 800 };
const repeat = { count: 1, step: { x: 0, y: 0, z: 0 } };
/** The shape of the stored v3 chair: a rope hoop (role frame, but rope), a metal frame, cords and a cushion. */
const DRAFT = {
  summary: 'hoop chair',
  shapeClass: 'seating',
  materials: [
    { id: 'rope', preset: 'fabric', color: '#a39a8d', sample: null, swatch: null },
    { id: 'frame', preset: 'metal_painted', color: '#26282a', sample: null, swatch: null },
  ],
  boxes: [{ id: 'foot_plate', role: 'leg', min: { x: 0, y: 0, z: 0 }, max: { x: 10, y: 5, z: 10 }, bevel: 0, material: 'frame', mirror: 'none', repeat, photo: false }],
  cylinders: [
    { id: 'back_leg', role: 'leg', section: 'round', from: { x: 75, y: 0, z: 70 }, to: { x: 170, y: 240, z: 240 }, radiusFrom: 7, radiusTo: 7, material: 'frame', mirror: 'x', repeat },
    { id: 'side_rail', role: 'frame', section: 'round', from: { x: 123, y: 120, z: 155 }, to: { x: 138, y: 120, z: 641 }, radiusFrom: 6, radiusTo: 6, material: 'frame', mirror: 'x', repeat },
    { id: 'rope_post', role: 'frame', section: 'round', from: { x: 400, y: 300, z: 300 }, to: { x: 400, y: 400, z: 300 }, radiusFrom: 7, radiusTo: 7, material: 'rope', mirror: 'none', repeat },
  ],
  fronts: [],
  rings: [
    { id: 'hoop', role: 'frame', centre: { x: 410, y: 544, z: 340 }, normal: { x: 0, y: 766, z: 643 }, radius: 395, tube: 15, ellipse: 0.95, arcStart: 0, arcEnd: 360, material: 'rope', mirror: 'none', repeat },
    { id: 'cushion_rim', role: 'cushion', centre: { x: 410, y: 454, z: 447 }, normal: { x: 0, y: 766, z: 643 }, radius: 185, tube: 25, ellipse: 1, arcStart: 0, arcEnd: 360, material: 'rope', mirror: 'none', repeat },
  ],
  panels: [{ id: 'seat_cords', role: 'panel', ring: 'hoop' }],
  frontPhoto: null,
  uncertain: [],
};

const table = new Map([['F1', { x: 695, y: 0, z: 679 }], ['hoop.back-top', { x: 410, y: 785, z: 53 }]]);

describe('OC-11 landmarks on the hoop', () => {
  it('takes the largest ring as the hoop and names its points as the engine draws the ring', () => {
    const hoop = hoopOf(DRAFT)!;
    expect(hoop.id).toBe('hoop');
    const marks = new Map(hoopLandmarks(hoop).map((l) => [l.name, l]));
    // Tilted back: the top is high and at the back, the bottom low and at the front, left and right at the centre's height.
    expect(marks.get('hoop.back-top')).toMatchObject({ x: 410, y: 785, z: 53 });
    expect(marks.get('hoop.front-bottom')).toMatchObject({ x: 410, y: 303, z: 627 });
    expect(marks.get('hoop.left')).toMatchObject({ x: 15, y: 544, z: 340 });
    expect(marks.get('hoop.right')).toMatchObject({ x: 805, y: 544, z: 340 });
    expect(marks.has('hoop@30') && marks.has('hoop@330') && marks.has('hoop.centre')).toBe(true);
    // The oval's half extent along its top is radius × ellipse.
    const top = ringPoint(hoop, 90);
    expect(Math.hypot(top.y - 544, top.z - 340)).toBeCloseTo(395 * 0.95, 6);
  });
});

describe('OC-11 landmarks from the scan', () => {
  const measure: ScanMeasureJson = {
    alignment: { yawDeg: 2, symmetry: 0.5, topZmm: -274, method: '' },
    scanSize: { x: 805, y: 790, z: 728 },
    declared: { x: 820, y: 800, z: 700 },
    feet: [
      { id: 'F1', x: 702, y: 0, z: 662, sizeX: 12, sizeZ: 14, count: 82 },
      { id: 'F2', x: 399, y: 0, z: 96, sizeX: 8, sizeZ: 10, count: 74 },
      { id: 'F3', x: 133, y: 0, z: 696, sizeX: 0, sizeZ: 0, count: 0, extrapolated: true },
    ],
    slices: [
      { y: 40, clusters: [{ id: 'S40.1', x: 399, y: 40, z: 120, sizeX: 8, sizeZ: 9, count: 26 }, { id: 'S40.2', x: 145, y: 40, z: 670, sizeX: 1, sizeZ: 2, count: 24 }, { id: 'S40.3', x: 693, y: 40, z: 644, sizeX: 10, sizeZ: 7, count: 20 }] },
      { y: 80, clusters: [{ id: 'S80.1', x: 398, y: 80, z: 156, sizeX: 21, sizeZ: 28, count: 50 }, { id: 'S80.2', x: 680, y: 80, z: 619, sizeX: 8, sizeZ: 8, count: 24 }] },
      { y: 120, clusters: [{ id: 'S120.1', x: 397, y: 120, z: 230, sizeX: 126, sizeZ: 127, count: 170 }, { id: 'S120.2', x: 661, y: 120, z: 589, sizeX: 15, sizeZ: 24, count: 44 }] },
      { y: 160, clusters: [{ id: 'S160.1', x: 404, y: 160, z: 198, sizeX: 4, sizeZ: 10, count: 22 }, { id: 'S160.2', x: 600, y: 160, z: 300, sizeX: 4, sizeZ: 4, count: 6 }] },
    ],
  };

  it('puts a foot near the centre plane on it and makes mirrored pairs of the others', () => {
    const scan = scanLandmarks(measure, BOX);
    const feet = new Map(scan.feet.map((f) => [f.name, f]));
    expect(feet.get('F2')).toMatchObject({ x: 410, y: 0, z: 96 });
    expect(feet.get('F1')!.x + feet.get('F3')!.x).toBe(820);
    expect(feet.get('F1')!.z).toBe(feet.get('F3')!.z);
    expect(feet.get('F3')!.what).toMatch(/lost/);
    expect(scan.notes).toHaveLength(2);
  });

  it('traces each leg up from its foot, stepping over one wide cut, and leaves the rest loose', () => {
    const scan = scanLandmarks(measure, BOX);
    const chain = (foot: string) => scan.chains[scan.feet.findIndex((f) => f.name === foot)]!.points.map((p) => p.name.split('.')[1]);
    // The back leg: 40, 80, the wide cut at 120 stepped over, 160.
    expect(chain('F2')).toEqual(['40', '80', '160']);
    expect(chain('F1')).toEqual(['40', '80', '120']);
    expect(chain('F3')).toEqual(['40']);
    expect(scan.dropped).toBe(1);
    expect(scan.loose.map((l) => l.name)).toEqual(['S160.2']);
  });
});

describe('OC-11 points written as a landmark plus an offset', () => {
  it('resolves a name, a name plus or minus an offset, and says why it cannot', () => {
    expect(resolvePoint('F1', table)).toEqual({ x: 695, y: 0, z: 679 });
    expect(resolvePoint('hoop.back-top + (0, -20, -35)', table)).toEqual({ x: 410, y: 765, z: 18 });
    expect(resolvePoint('hoop.back-top - (0, 20, 3.5)', table)).toEqual({ x: 410, y: 765, z: 49.5 });
    expect(resolvePoint('hoop.back-top-(0,20,0)', table)).toEqual({ x: 410, y: 765, z: 53 });
    expect(resolvePoint('F9', table)).toEqual({ error: expect.stringMatching(/not a landmark/) });
    expect(resolvePoint('(10, 20, 30)', table)).toEqual({ error: expect.stringMatching(/is not a landmark/) });
    expect(resolvePoint('F1 + (1, 2)', table)).toEqual({ error: expect.any(String) });
  });
});

describe('OC-11 bars to cylinders', () => {
  const landmarks: Landmark[] = [
    { name: 'F1', x: 695, y: 0, z: 679, what: '' },
    { name: 'F2', x: 405, y: 0, z: 96, what: '' },
    { name: 'hoop.back-top', x: 410, y: 785, z: 53, what: '' },
    { name: 'hoop.front-bottom', x: 410, y: 303, z: 627, what: '' },
  ];
  const style = { material: 'frame', radius: 7 };

  it('builds a bent bar as one cylinder per straight piece, sharing its bends, legs where it reaches the floor', () => {
    const built = barsToCylinders(
      {
        joints: [{ id: 'knee', at: 'F2 + (0, 230, 130)' }],
        bars: [{ id: 'back', from: 'F2', via: ['knee'], to: 'hoop.back-top - (0, 20, 30)', mirror: 'x', radius: null, photos: [2], why: '' }],
      },
      landmarks,
      BOX,
      style,
    );
    expect(built.refused).toEqual([]);
    // F2 is 5 mm off the centre plane: snapped onto it, and a mirrored bar on the plane is built once.
    expect(built.cylinders.map((c) => c.id)).toEqual(['back_1', 'back_2']);
    expect(built.cylinders[0]).toMatchObject({ role: 'leg', from: { x: 410, y: 0, z: 96 }, to: { x: 410, y: 230, z: 226 }, radiusFrom: 7, material: 'frame', mirror: 'none' });
    expect(built.cylinders[1]).toMatchObject({ role: 'frame', from: { x: 410, y: 230, z: 226 }, to: { x: 410, y: 765, z: 23 } });
    expect(built.notes.some((n) => /built once/.test(n))).toBe(true);
  });

  it('mirrors a side bar, takes its own radius, pulls points into the box and refuses what it cannot resolve', () => {
    const built = barsToCylinders(
      {
        joints: [{ id: 'F1', at: 'F2' }],
        bars: [
          { id: 'front_leg', from: 'F1', via: [], to: 'hoop.front-bottom + (200, 0, 120)', mirror: 'x', radius: 9, photos: [], why: '' },
          { id: 'ghost', from: 'F1', via: [], to: 'nowhere', mirror: 'none', radius: null, photos: [], why: '' },
          { id: 'dot', from: 'F1', via: [], to: 'F1 + (0, 0, 0)', mirror: 'none', radius: null, photos: [], why: '' },
          { id: 'front_leg', from: 'F1', via: [], to: 'F2', mirror: 'none', radius: null, photos: [], why: '' },
        ],
      },
      landmarks,
      BOX,
      style,
    );
    expect(built.cylinders).toHaveLength(1);
    expect(built.cylinders[0]).toMatchObject({ id: 'front_leg', mirror: 'x', radiusFrom: 9, to: { x: 610, y: 303, z: 700 } });
    expect(built.notes.some((n) => /z 747 pulled into the box/.test(n))).toBe(true);
    expect(built.refused.map((r) => r.id)).toEqual(['F1', 'ghost', 'dot', 'front_leg']);
  });

  it('replaces the metal frame and keeps the rope hoop, the rope parts, the cords and the cushion', () => {
    const style2 = frameStyle(DRAFT);
    expect(style2).toEqual({ material: 'frame', radius: 7 });
    const cylinder = { id: 'new_leg', role: 'leg', from: { x: 410, y: 0, z: 96 }, to: { x: 410, y: 230, z: 226 } };
    const { draft, removed } = replaceFrame(DRAFT, [cylinder]);
    expect(removed.sort()).toEqual(['back_leg', 'foot_plate', 'side_rail']);
    expect((draft.cylinders as { id: string }[]).map((c) => c.id)).toEqual(['rope_post', 'new_leg']);
    expect(draft.boxes).toEqual([]);
    expect(draft.rings).toEqual(DRAFT.rings);
    expect(draft.panels).toEqual(DRAFT.panels);
    expect(draft.materials).toEqual(DRAFT.materials);
    // The source draft itself is not changed.
    expect(DRAFT.cylinders).toHaveLength(3);
  });

  it('reads an answer leniently and draws a map with the bars', () => {
    expect(frameAnswerOf(null)).toBeNull();
    expect(frameAnswerOf({ topology: 'three legs' })).toBeNull();
    const answer = frameAnswerOf({ topology: 't', joints: [{ id: 'k', at: 'F1' }], bars: [{ id: 'b', from: 'F1', to: 'F2', mirror: 'sideways', radius: '7', photos: [1, 'x'] }] })!;
    expect(answer.bars[0]).toEqual({ id: 'b', from: 'F1', via: [], to: 'F2', mirror: 'none', radius: null, photos: [1], why: '' });
    const svg = landmarkMapSvg({ box: BOX, hoop: hoopOf(DRAFT), landmarks, chains: [], bars: [{ id: 'b', mirror: 'x', points: [{ x: 695, y: 0, z: 679 }, { x: 410, y: 303, z: 627 }] }], title: 'a & b' });
    expect(svg.startsWith('<svg')).toBe(true);
    expect(svg).toContain('a &amp; b');
    expect(svg.match(/stroke="#111"/g)).toHaveLength(6);
  });
});

describe('OC-11 frame prompts', () => {
  const chair: ProductFacts = { name: 'Hoop chair', category: 'sandalye', width: 0.82, depth: 0.7, height: 0.8, notes: 'four legs' };
  const scan = { feet: 3, scanSize: { x: 805, y: 790, z: 728 }, notes: ['F2 moved 11 mm onto the centre plane x = 410'], dropped: 17 };
  const marks = [{ name: 'F2', x: 410, y: 0, z: 96, what: 'a foot' }];

  it('gives the landmarks and the scan\'s facts, and asks only about the frame', () => {
    const task = frameTask(chair, 9, marks, scan, []);
    expect(task).toContain('- F2: (410, 0, 96) a foot');
    expect(task).toContain('the scan shows 3 floor contacts');
    expect(task).toContain('cannot see a rail that runs level');
    expect(task).toContain('the scan and the photos decide');
    expect(frameCheckTask(chair, 9, marks, scan, { bars: [] })).toContain('only the frame');
  });

  it('has schemas whose every object is closed and lists all its fields as required', () => {
    const walk = (schema: unknown): void => {
      if (Array.isArray(schema)) return schema.forEach(walk);
      if (typeof schema !== 'object' || schema === null) return;
      const s = schema as Record<string, unknown>;
      if (s.type === 'object') {
        expect(s.additionalProperties).toBe(false);
        expect([...(s.required as string[])].sort()).toEqual(Object.keys(s.properties as object).sort());
      }
      Object.values(s).forEach(walk);
    };
    walk(FRAME_SCHEMA);
    walk(FRAME_CHECK_SCHEMA);
  });
});
