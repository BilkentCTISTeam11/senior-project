/**
 * CV3-11 (S2) engine tests: runs per light type (goldens on a rect room and an L-shaped framed room), every `LIGHT_*` / recess-extra code
 * with its severity, the recess extras of `ledRuns`, the prices in `estimate.walls`, and the snap.
 */
import { describe, expect, it } from 'vitest';
import { RENODA_REFERENCE_CARD_V1, SceneDocumentSchema, emptyScene, type CeilingFrame, type DesignZone, type LightLine, type RoomDocument } from '@keyif/scene-schema';
import { summarizeCost } from './cost';
import { changedLightLines, designLayerIssues, snapDesignZones } from './designZones';
import { designOf, effectiveRoom } from './effectiveRoom';
import { LIGHT_LINE_PROFILE_PER_M_KURUS, frameGapOf, lightLinePrice, lightLineRuns, type LightLineGeometry } from './lightLines';
import { LED_STRIP_PER_M_KURUS } from './runs/storagePrice';
import { RECESS_BACKLIGHT_PER_M2_KURUS, ledRuns, wallTreatmentPrice, type TreatmentZone } from './wallTreatments';

/** A lip: a riser at the wall, a 20 cm ledge, then the 10 cm slab lip (3 cm thick), all at 12 cm drop. */
const LIP: CeilingFrame = { width: 0.3, elevation: 0.12, profile: [{ run: 0, drop: 0.12 }, { run: 0.2, drop: 0.12 }, { run: 0.1, drop: 0.12, thickness: 0.03 }] };
const room = (over: Partial<RoomDocument> = {}): RoomDocument => ({
  schemaVersion: 1,
  source: 'CONFIGURATOR_POLYGON',
  originClass: 'C',
  floorPolygon: [[0, 0], [5, 0], [5, 4], [0, 4]],
  ceilingHeight: 2.7,
  openings: [
    { id: 'door', type: 'DOOR', wallIndex: 0, offset: 3.5, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' },
    // On the x = 5 wall; its head (2.7) reaches into the frame.
    { id: 'win', type: 'WINDOW', wallIndex: 1, offset: 1, width: 1.5, height: 1.8, sillHeight: 0.9, swing: 'NONE' },
  ] as RoomDocument['openings'],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
  walls: [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }],
  ...over,
});
const lRoom = (): RoomDocument =>
  room({
    floorPolygon: [[0, 0], [6, 0], [6, 3], [3, 3], [3, 5], [0, 5]],
    openings: [],
    walls: [0, 1, 2, 3, 4, 5].map((i) => ({ id: `w${i}` })),
    ceilingFrame: LIP,
  });

const line = (id: string, type: LightLine['type'], host: object, over: object = {}) => ({ id, kind: 'LIGHT_LINE', type, host, ...over });
const cove = (id = 'cove', host: object = { kind: 'FRAME' }) => line(id, 'COVE', host);
const wallHost = (over: object = {}) => ({ kind: 'WALL', wallId: 'w2', from: 0.5, to: 2.5, edge: 'CEILING', ...over });
const gap = (over: object = {}, id = 'gap') => line(id, 'SHADOW_GAP', wallHost(over));
const slot = (a: [number, number], b: [number, number], over: object = {}, id = 'slot') => line(id, 'SLOT', { kind: 'CEILING', a, b }, over);
const washer = (over: object = {}, id = 'washer') => line(id, 'WASHER', wallHost(over));

/** Unparsed data on purpose: the engine is also called with plain objects (a host the schema refuses reaches it that way). */
const zonesOf = (zones: unknown[]) => zones as DesignZone[];
const resolved = (zones: unknown[], r: RoomDocument = room()) => designOf(effectiveRoom(r, { designZones: zonesOf(zones) }));
const issues = (zones: unknown[], r: RoomDocument = room(), stored = false) =>
  designLayerIssues(zonesOf(zones), resolved(zones, r), stored ? zonesOf(zones) : undefined).map((i) => [i.code, i.severity, i.zoneIds[0]]);
const only = (zone: unknown, r: RoomDocument = room()): LightLineGeometry => {
  const design = resolved([zone], r);
  expect(design.conflicts).toEqual([]);
  return design.lightLines[0]!;
};
const metres = (l: LightLineGeometry) => Math.round(l.runs.reduce((s, run) => s + run.length, 0) * 1000) / 1000;

describe('goldens: every light type on a rect room and an L-shaped framed room', () => {
  const rect = {
    COVE: [cove(), room({ ceilingFrame: LIP })],
    SHADOW_GAP: [gap(), room()],
    SLOT: [slot([1, 1], [3, 1]), room()],
    WASHER: [washer(), room()],
  } as const;
  const ell = {
    COVE: [cove(), lRoom()],
    SHADOW_GAP: [gap({ wallId: 'w3', from: 0.2, to: 1.8, edge: 'FLOOR' }), lRoom()],
    SLOT: [slot([1, 1], [4, 1]), lRoom()],
    WASHER: [washer({ wallId: 'w0', from: 1, to: 4, offset: 0.5 }), lRoom()],
  } as const;
  for (const [name, cases] of [['rect', rect], ['L', ell]] as const)
    for (const [type, [zone, r]] of Object.entries(cases))
      it(`${type} in the ${name} room`, () => expect(only(zone, r)).toMatchSnapshot());
});

describe('cove ring', () => {
  it('metres = ring perimeter less the opening that reaches into the frame; the strip sits on the lip behind its inner face', () => {
    const c = only(cove(), room({ ceilingFrame: LIP }));
    // Ring of the ledge: 20 cm in, 4.6 × 3.6 = 16.4 m, less the 1.5 m window (the 2.1 m door stays under the 2.58 m frame).
    expect(metres(c)).toBe(14.9);
    expect(c.runs.map((r) => r.wallIndex)).toEqual([0, 1, 1, 2, 3]);
    expect(c.runs[0]!.box.y).toEqual([2.61, 2.618]);
    expect(c.runs[0]!.box.d).toEqual([0.254, 0.27]);
    // The boxes stop at the strip band's own corner (27 cm in), the metres stay on the ledge ring (20 cm in).
    expect(c.runs[0]!.box.s).toEqual([0.27, 4.73]);
    expect(c.runs[0]!.length).toBe(4.6);
    expect(c.wash).toMatchObject({ plane: 'CEILING', dir: 'INWARD', height: 0.35 });
    expect(metres(only(cove(), room({ ceilingFrame: LIP, openings: [] })))).toBe(16.4);
  });

  it('an L room: six sides, the reflex corner included', () => {
    const c = only(cove(), lRoom());
    expect(c.runs).toHaveLength(6);
    expect(metres(c)).toBe(20.4);
  });

  it('a preset frame is the host by its zone id; then the room has no frame of its own', () => {
    const merged = room({ ceilingFrame: LIP });
    const design = { presetFrame: { zoneId: 'cp', frame: LIP } };
    const run = (host: object, ctx = design) => lightLineRuns(cove('c', host) as unknown as LightLine, merged, ctx);
    expect(run({ kind: 'FRAME', zoneId: 'cp' }).ok).toBe(true);
    expect(run({ kind: 'FRAME', zoneId: 'gone' })).toMatchObject({ code: 'LIGHT_LINE_HOST_MISSING' });
    expect(run({ kind: 'FRAME' })).toMatchObject({ code: 'LIGHT_LINE_HOST_MISSING' });
  });
});

/** GENEL-28: a 20 cm step at 20 cm, a 15 cm gap at 5 cm, a 20 cm step at 20 cm. */
const GAP_STEPS = [{ run: 0, drop: 0.2 }, { run: 0.2, drop: 0.2 }, { run: 0, drop: 0.05 }, { run: 0.15, drop: 0.05 }, { run: 0, drop: 0.2 }, { run: 0.2, drop: 0.2 }];
const frameOf = (profile: object[]): CeilingFrame => ({ width: 0.55, elevation: 0.2, profile }) as CeilingFrame;
const GAP_FRAME = frameOf(GAP_STEPS);
const GAP_LIP_FRAME = frameOf([...GAP_STEPS, { run: 0.1, drop: 0.2, thickness: 0.03 }]);
const between = (id = 'between', host: object = { kind: 'FRAME' }) => line(id, 'COVE', host, { gap: 1 });
const patched = (at: number, patch: object) => frameOf(GAP_STEPS.map((s, k) => (k === at ? { ...s, ...patch } : s)));

describe('GENEL-28: the gap between two ceiling steps', () => {
  it('is the flat band between two steps that both hang at least 3 cm lower', () => {
    expect(frameGapOf(GAP_FRAME)).toEqual({ from: 3, to: 3 });
    expect(frameGapOf(GAP_LIP_FRAME)).toEqual({ from: 3, to: 3 });
    // Two flat entries of one height are one gap, and their widths add up.
    const split = [...GAP_STEPS.slice(0, 3), { run: 0.02, drop: 0.05 }, { run: 0.02, drop: 0.05 }, ...GAP_STEPS.slice(4)];
    expect(frameGapOf(frameOf(split))).toEqual({ from: 3, to: 4 });
    // The outer step may be sloped: its face to the gap is still upright.
    expect(frameGapOf(frameOf([{ run: 0.2, drop: 0.2 }, ...GAP_STEPS.slice(2)]))).toEqual({ from: 2, to: 2 });
    // Steps of different heights, each exactly 3 cm lower.
    expect(frameGapOf(frameOf([{ run: 0, drop: 0.08 }, { run: 0.2, drop: 0.08 }, { run: 0, drop: 0.05 }, { run: 0.03, drop: 0.05 }, { run: 0, drop: 0.08 }, { run: 0.2, drop: 0.08 }]))).toEqual({ from: 3, to: 3 });
  });

  it.each([
    ['no profile', { width: 0.3, elevation: 0.12 } as CeilingFrame],
    ['a lip only', LIP],
    ['a gap under 3 cm', patched(3, { run: 0.029 })],
    ['an outer step under 3 cm', frameOf([{ run: 0, drop: 0.079 }, { run: 0.2, drop: 0.079 }, ...GAP_STEPS.slice(2)])],
    ['an inner step under 3 cm', frameOf([...GAP_STEPS.slice(0, 4), { run: 0, drop: 0.079 }, { run: 0.2, drop: 0.079 }])],
    ['a slope up to the gap', frameOf([{ run: 0, drop: 0.2 }, { run: 0.2, drop: 0.2 }, { run: 0.1, drop: 0.05 }, ...GAP_STEPS.slice(3)])],
    ['a slope down from the gap', frameOf([...GAP_STEPS.slice(0, 4), { run: 0.1, drop: 0.2 }, { run: 0.1, drop: 0.2 }])],
    ['steps that only go up to the open centre', frameOf(GAP_STEPS.slice(0, 4))],
    ['steps that only go down', frameOf([{ run: 0, drop: 0.05 }, { run: 0.2, drop: 0.05 }, { run: 0, drop: 0.1 }, { run: 0.2, drop: 0.1 }, { run: 0, drop: 0.2 }, { run: 0.2, drop: 0.2 }])],
    ['a slab in the gap', patched(3, { thickness: 0.02 })],
  ])('%s is no gap', (_name, frame) => {
    expect(frameGapOf(frame)).toBeNull();
    const conflicts = resolved([between()], room({ ceilingFrame: frame, openings: [] })).conflicts;
    expect(conflicts.map((c) => c.code)).toEqual(['LIGHT_COVE_NEEDS_LIP']);
    expect(issues([between()], room({ ceilingFrame: frame }))).toEqual([['LIGHT_COVE_NEEDS_LIP', 'BLOCK', 'between']]);
    expect(issues([between()], room({ ceilingFrame: frame }), true)).toEqual([['LIGHT_COVE_NEEDS_LIP', 'WARNING', 'between']]);
  });

  it('a stored line whose keys come in another order is the same line: the room taking its place away is a WARNING', () => {
    // The editor writes its own key order, the schema returns another, jsonb a third.
    const shuffled = (v: unknown): unknown =>
      v && typeof v === 'object' && !Array.isArray(v) ? Object.fromEntries(Object.entries(v).reverse().map(([k, x]) => [k, shuffled(x)])) : v;
    const step = [{ id: 'a', x: 2, z: 0, width: 2, depth: 4, elevation: 0.2 }] as RoomDocument['ceilingAreas'];
    for (const [zone, r, code] of [
      [between(), room({ ceilingFrame: LIP }), 'LIGHT_COVE_NEEDS_LIP'],
      [slot([1, 1], [3, 1], { width: 0.035 }), room({ ceilingAreas: step }), 'LIGHT_SLOT_CROSSES_PLANE'],
    ] as const) {
      const against = (stored: unknown) => designLayerIssues(zonesOf([zone]), resolved([zone], r), zonesOf([stored])).map((i) => [i.code, i.severity]);
      expect(against(shuffled(zone))).toEqual([[code, 'WARNING']]);
      expect(changedLightLines({ designZones: zonesOf([shuffled(zone)]) }, { designZones: zonesOf([zone]) })).toBe(false);
      // Another value is a change, and so is another order of a list.
      expect(against({ ...(shuffled(zone) as object), type: 'WASHER' })).toEqual([[code, 'BLOCK']]);
    }
    const [there, back] = [slot([1, 1], [3, 1]), slot([3, 1], [1, 1])];
    expect(changedLightLines({ designZones: zonesOf([there]) }, { designZones: zonesOf([back]) })).toBe(true);
  });

  it('steps that do not fit the room have their own words, at the gap and at the lip', () => {
    const small = room({ floorPolygon: [[0, 0], [1.2, 0], [1.2, 1.2], [0, 1.2]], openings: [], ceilingFrame: GAP_LIP_FRAME });
    for (const zone of [between(), cove()])
      expect(resolved([zone], small).conflicts.map((c) => [c.code, c.details?.context])).toEqual([['LIGHT_COVE_NEEDS_LIP', 'fit']]);
  });

  it('the refusal says which place is missing, so each has its own words', () => {
    const details = (zone: unknown, frame: CeilingFrame) => designLayerIssues(zonesOf([zone]), resolved([zone], room({ ceilingFrame: frame })), undefined)[0]?.details;
    expect(details(between(), LIP)).toMatchObject({ context: 'gap' });
    expect(details(cove(), GAP_FRAME)?.context).toBeUndefined();
  });

  it('the strip stands behind the wall-facing side of the next step, against the ceiling of the gap; metres = the perimeter there', () => {
    const g = only(between(), room({ ceilingFrame: GAP_FRAME, openings: [] }));
    // The next step begins 35 cm in: 4.3 x 3.3 m.
    expect(metres(g)).toBe(15.2);
    expect(g.gap).toBe(1);
    expect(g.runs.map((r) => r.wallIndex)).toEqual([0, 1, 2, 3]);
    expect(g.runs[0]!.box.d).toEqual([0.334, 0.35]);
    expect(g.runs[0]!.box.y).toEqual([2.642, 2.65]);
    expect(g.runs[0]!.box.s).toEqual([0.35, 4.65]);
    // The step hangs 15 cm under the gap: the whole strip is behind it.
    expect(g.runs[0]!.box.y[0]).toBeGreaterThan(2.7 - 0.2);
    // Lit: the gap's own ceiling from the strip to the wall side, and the 15 cm face of the outer step.
    expect(g.wash).toMatchObject({ plane: 'CEILING', dir: 'OUTWARD', height: 0.15, between: { y: 2.65, riser: 0.15, underside: 2.5 } });
    expect(g.wash!.ring!.map(([x, z]) => [Math.round(x * 1000), Math.round(z * 1000)])).toEqual([[350, 350], [4650, 350], [4650, 3650], [350, 3650]]);
    expect(g.wash!.between!.outer.map(([x, z]) => [Math.round(x * 1000), Math.round(z * 1000)])).toEqual([[200, 200], [4800, 200], [4800, 3800], [200, 3800]]);
  });

  it('goes round a reflex corner, and stops at an opening that reaches up into the outer step, as the lip light does', () => {
    const ell = only(between(), { ...lRoom(), ceilingFrame: GAP_FRAME });
    expect(ell.runs).toHaveLength(6);
    // The 22 m outline, 35 cm in: 8 x 0.35 m less.
    expect(metres(ell)).toBe(19.2);
    const framed = room({ ceilingFrame: GAP_LIP_FRAME });
    const [lip, gapLine] = resolved([cove(), between()], framed).lightLines;
    expect(lip!.runs.map((r) => r.wallIndex)).toEqual([0, 1, 1, 2, 3]);
    expect(gapLine!.runs.map((r) => r.wallIndex)).toEqual([0, 1, 1, 2, 3]);
    expect(metres(gapLine!)).toBe(13.7);
  });

  it('one line per place of a frame: lip and gap together, in either order; a second one at a place is refused', () => {
    const framed = room({ ceilingFrame: GAP_LIP_FRAME, openings: [] });
    expect(issues([cove(), between()], framed)).toEqual([]);
    expect(resolved([between(), cove()], framed).lightLines.map((l) => [l.zoneId, l.gap])).toEqual([['between', 1], ['cove', undefined]]);
    expect(issues([between(), cove(), between('again')], framed)).toEqual([['LIGHT_COVE_DUPLICATE', 'BLOCK', 'again']]);
  });

  it('the line of the lip is the same with and without a line in the gap', () => {
    const framed = room({ ceilingFrame: GAP_LIP_FRAME });
    expect(resolved([between(), cove()], framed).lightLines[1]).toEqual(resolved([cove()], framed).lightLines[0]);
  });

  it('a gap of the ceiling preset frame', () => {
    const run = (host: object) => lightLineRuns(between('c', host) as unknown as LightLine, room({ ceilingFrame: GAP_FRAME }), { presetFrame: { zoneId: 'cp', frame: GAP_FRAME } });
    expect(run({ kind: 'FRAME', zoneId: 'cp' }).ok).toBe(true);
    expect(run({ kind: 'FRAME' })).toMatchObject({ code: 'LIGHT_LINE_HOST_MISSING' });
  });

  it('the price is the metres of the strip, on a row of its own name; the snap leaves the line as it is', () => {
    const framed = room({ ceilingFrame: GAP_LIP_FRAME, openings: [] });
    expect(lightLinePrice(resolved([cove(), between()], framed)).lines.map((l) => [l.kind, l.lightType, l.zoneId, l.quantity, l.kurus])).toEqual([
      ['lightLine', 'COVE', 'cove', 13.6, 13.6 * LED_STRIP_PER_M_KURUS],
      ['lightLine', 'COVE_GAP', 'between', 15.2, 15.2 * LED_STRIP_PER_M_KURUS],
    ]);
    const zones = zonesOf([cove(), between()]);
    expect(snapDesignZones(zones, framed.floorPolygon, framed.walls)).toBe(zones);
  });
});

describe('LIGHT_* rules: BLOCK when new, WARNING when stored, the line left out', () => {
  const framed = room({ ceilingFrame: LIP });
  const dropped = room({ ceilingAreas: [{ id: 'a', x: 2, z: 0.5, width: 2, depth: 2, elevation: 0.2 }] as RoomDocument['ceilingAreas'] });
  const cases: [string, string, unknown[], RoomDocument][] = [
    ['a host of the wrong kind', 'LIGHT_LINE_HOST_MISMATCH', [line('x', 'COVE', wallHost())], room()],
    ['a wall that is gone', 'LIGHT_LINE_HOST_MISSING', [gap({ wallId: 'w9' })], room()],
    ['no frame at all', 'LIGHT_LINE_HOST_MISSING', [cove()], room()],
    ['a preset that is gone', 'LIGHT_LINE_HOST_MISSING', [cove('x', { kind: 'FRAME', zoneId: 'nope' })], framed],
    ['a frame without a lip', 'LIGHT_COVE_NEEDS_LIP', [cove()], room({ ceilingFrame: { width: 0.3, elevation: 0.12 } })],
    ['a floor gap under a door', 'LIGHT_LINE_OVER_OPENING', [gap({ wallId: 'w0', from: 3, to: 4, edge: 'FLOOR' })], room()],
    ['a ceiling gap over a tall window', 'LIGHT_LINE_OVER_OPENING', [gap({ wallId: 'w1' })], room()],
    ['a ceiling gap under a frame', 'LIGHT_LINE_UNDER_FRAME', [gap()], framed],
    ['a slot too near a wall', 'LIGHT_LINE_AT_WALL', [slot([0.05, 1], [2, 1])], room()],
    ['a slot across the L notch', 'LIGHT_LINE_AT_WALL', [slot([5, 2], [2, 4])], lRoom()],
    ['a washer running into the corners', 'LIGHT_LINE_AT_WALL', [washer({ from: 0, to: 2 })], room()],
    ['a short slot', 'LIGHT_LINE_LENGTH', [slot([1, 1], [1.2, 1])], room()],
    ['a long slot', 'LIGHT_LINE_LENGTH', [slot([0.5, 0.5], [4.5, 5.5])], room({ floorPolygon: [[0, 0], [8, 0], [8, 8], [0, 8]], openings: [] })],
    ['a short washer', 'LIGHT_LINE_LENGTH', [washer({ from: 1, to: 1.2 })], room()],
    ['a slot into a dropped area', 'LIGHT_SLOT_CROSSES_PLANE', [slot([1, 1], [3, 1])], dropped],
    ['a washer under a dropped area edge', 'LIGHT_SLOT_CROSSES_PLANE', [washer({ wallId: 'w0', from: 1, to: 3, offset: 0.6 })], dropped],
    ['a slot from the frame band into the open centre', 'LIGHT_SLOT_CROSSES_PLANE', [slot([0.15, 1], [2, 1])], framed],
  ];
  it.each(cases)('%s: %s', (_name, code, zones, r) => {
    const id = (zones[0] as { id: string }).id;
    expect(issues(zones, r)).toEqual([[code, 'BLOCK', id]]);
    expect(issues(zones, r, true)).toEqual([[code, 'WARNING', id]]);
    expect(resolved(zones, r).lightLines).toEqual([]);
  });

  it('a slot wholly inside a dropped area or the flat frame band is drawn at that height', () => {
    expect(only(slot([2.5, 1], [3.5, 1]), dropped).runs[0]!.box.y).toEqual([2.552, 2.56]);
    const flat = room({ ceilingFrame: { width: 0.5, elevation: 0.1 } });
    expect(only(slot([1, 0.25], [3, 0.25]), flat).runs[0]!.box.y).toEqual([2.652, 2.66]);
  });

  it('a washer over a window is normal', () => {
    expect(only(washer({ wallId: 'w1' })).runs[0]!.length).toBe(2);
  });

  it('one cove per frame: the first wins', () => {
    expect(issues([cove('a'), cove('b')], framed)).toEqual([['LIGHT_COVE_DUPLICATE', 'BLOCK', 'b']]);
    expect(resolved([cove('a'), cove('b')], framed).lightLines.map((l) => l.zoneId)).toEqual(['a']);
  });

  it('at most 12 slots', () => {
    const slots = Array.from({ length: 13 }, (_, i) => slot([1, 0.5 + i * 0.2], [3, 0.5 + i * 0.2], {}, `s${i}`));
    expect(issues(slots)).toEqual([['DESIGN_ZONES_OVER_CAP', 'BLOCK', undefined]]);
    expect(issues(slots.slice(1))).toEqual([]);
  });
});

describe('slots and washers against structures and skylights', () => {
  const newWall = { id: 'nw', kind: 'NEW_WALL', x: 2, z: 2, width: 1, depth: 0.1, rotationY: 0 };
  const skylight = { id: 'sky', kind: 'CEILING_OPENING', x: 2, z: 2, width: 1, depth: 1, rotationY: 0, wellDepth: 0.2, host: 'ROOF' };
  const light = (zones: unknown[], previous?: unknown[], r: RoomDocument = room()) =>
    designLayerIssues(zonesOf(zones), resolved(zones, r), previous ? zonesOf(previous) : undefined)
      .filter((i) => i.code.startsWith('LIGHT_'))
      .map((i) => [i.code, i.severity, i.zoneIds]);

  it.each([['a designed new wall', newWall, 'nw', 1.9], ['a skylight', skylight, 'sky', 1.42]] as const)(
    'under %s crosses the plane, near it is at a wall; a stored line another zone puts out is a BLOCK',
    (_name, other, id, nearZ) => {
      const under = slot([1, 2], [3, 2]);
      expect(light([under, other], [under])).toEqual([['LIGHT_SLOT_CROSSES_PLANE', 'BLOCK', ['slot', id]]]);
      expect(light([under, other], [under, other])).toEqual([['LIGHT_SLOT_CROSSES_PLANE', 'WARNING', ['slot', id]]]);
      expect(light([slot([1, nearZ], [3, nearZ]), other])).toEqual([['LIGHT_LINE_AT_WALL', 'BLOCK', ['slot', id]]]);
    },
  );

  it('a scanned column does the same without naming a zone; a washer too', () => {
    const column = room({ structures: [{ id: 'col', kind: 'COLUMN', shape: 'RECT', x: 3.5, z: 3.7, width: 0.4, depth: 0.4, rotationY: 0 }] as RoomDocument['structures'] });
    expect(light([washer()], undefined, column)).toEqual([['LIGHT_SLOT_CROSSES_PLANE', 'BLOCK', ['washer']]]);
  });
});

describe('local ceiling height and frame causes', () => {
  const alongW2 = (from: number, width: number) => room({ ceilingAreas: [{ id: 'a', x: from, z: 3, width, depth: 1, elevation: 0.2 }] as RoomDocument['ceilingAreas'] });

  it('the shadow gap and the washer wash follow a dropped area along the wall; a span across its edge is refused', () => {
    // Wall w2 runs from x = 5 to x = 0, so the span 0.5..2.5 is x = 2.5..4.5.
    const low = alongW2(2, 3);
    expect(only(gap(), low).profile[0]!.box.y).toEqual([2.48, 2.5]);
    expect(only(gap(), low).runs[0]!.box.y).toEqual([2.492, 2.5]);
    expect(issues([gap()], alongW2(3, 2))).toEqual([['LIGHT_SLOT_CROSSES_PLANE', 'BLOCK', 'gap']]);
    const deep = room({ ceilingAreas: [{ id: 'a', x: 0, z: 2, width: 5, depth: 2, elevation: 0.7 }] as RoomDocument['ceilingAreas'] });
    expect(only(washer(), deep).wash!.height).toBe(1);
  });

  it('a cove whose preset frame is gone names the preset, so removing it is a BLOCK', () => {
    const line = cove('c', { kind: 'FRAME', zoneId: 'cp' });
    const preset = { id: 'cp', kind: 'CEILING_PRESET', areas: [] };
    const out = designLayerIssues(zonesOf([line]), resolved([line]), zonesOf([line, preset])).map((i) => [i.code, i.severity, i.zoneIds]);
    expect(out).toEqual([['LIGHT_LINE_HOST_MISSING', 'BLOCK', ['c', 'cp']]]);
  });
});

describe('recess lighting extras', () => {
  const recess = (over: object = {}) => ({ id: 'r1', from: 0.5, to: 1.1, bottom: 0.9, top: 1.8, depth: 0.12, ...over });
  const treated = (r: object): TreatmentZone => ({ zoneId: 'z', from: 0, to: 2, top: 2.7, protrusion: 0.15, recesses: [recess(r)] });
  const lining = (r: object) => ({ id: 'w', kind: 'WALL_ZONE', wallId: 'w2', from: 0.2, to: 3, protrusion: 0.15, recesses: [recess(r)] });

  it('side strips run height − 4 cm; shelf strips sit under each shelf, 3 cm behind the front', () => {
    const runs = ledRuns(treated({ shelves: 2, led: true, ledSides: true, ledShelves: true }));
    expect(runs.map((r) => [r.kind, r.box.key, r.length])).toEqual([
      ['RECESS', 'led:r1', 0.56], ['RECESS_SIDE', 'led:r1:left', 0.86], ['RECESS_SIDE', 'led:r1:right', 0.86], ['RECESS_SHELF', 'led:r1:shelf0', 0.56], ['RECESS_SHELF', 'led:r1:shelf1', 0.56],
    ]);
    expect(runs[3]!.box.y).toEqual([1.1795, 1.1875]);
    expect(runs[3]!.box.d).toEqual([0.104, 0.12]);
  });

  it('the metres add to the led line; back glow is its own m² line', () => {
    const price = wallTreatmentPrice(resolved([lining({ shelves: 1, ledSides: true, ledShelves: true, backGlow: true })]));
    expect(price.lines.map((l) => [l.kind, l.quantity, l.unit])).toEqual([['recess', 1, 'PIECE'], ['led', 2.28, 'METRE'], ['recessBackGlow', 0.54, 'M2']]);
    expect(price.lines[2]!.kurus).toBe(Math.round(RECESS_BACKLIGHT_PER_M2_KURUS * 0.54));
  });

  it('shelf LED without shelves and back glow with a back finish: reported, the recess stays, the extra is not priced', () => {
    const shelfless = [lining({ ledShelves: true })];
    expect(issues(shelfless)).toEqual([['RECESS_SHELF_LED_NO_SHELVES', 'BLOCK', 'w']]);
    expect(issues(shelfless, room(), true)).toEqual([['RECESS_SHELF_LED_NO_SHELVES', 'WARNING', 'w']]);
    const finished = [lining({ backGlow: true, backFinish: { key: 'k' } })];
    expect(issues(finished)).toEqual([['RECESS_BACKGLOW_WITH_FINISH', 'BLOCK', 'w']]);
    expect(issues(finished, room(), true)).toEqual([['RECESS_BACKGLOW_WITH_FINISH', 'WARNING', 'w']]);
    expect(resolved(finished).wallZones[0]!.recesses).toHaveLength(1);
    expect(wallTreatmentPrice(resolved(finished)).lines.map((l) => l.kind)).toEqual(['recess']);
  });
});

describe('prices', () => {
  const metre = (type: keyof typeof LIGHT_LINE_PROFILE_PER_M_KURUS) => LED_STRIP_PER_M_KURUS + LIGHT_LINE_PROFILE_PER_M_KURUS[type];

  it('metres × the LED rate plus the profile rate per type; a cove is the LED only; a refused line costs nothing', () => {
    const price = lightLinePrice(resolved([cove(), slot([1, 1], [3, 1]), washer({ wallId: 'w3', from: 1, to: 2.5, offset: 0.5 }), gap()], room({ ceilingFrame: LIP })));
    expect(price.lines.map((l) => [l.kind, l.lightType, l.zoneId, l.quantity, l.kurus])).toEqual([
      ['lightLine', 'COVE', 'cove', 14.9, 14.9 * LED_STRIP_PER_M_KURUS],
      ['lightLine', 'SLOT', 'slot', 2, 2 * metre('SLOT')],
      ['lightLine', 'WASHER', 'washer', 1.5, 1.5 * metre('WASHER')],
    ]);
    expect(lightLinePrice(resolved([gap()])).lines[0]!.kurus).toBe(2 * metre('SHADOW_GAP'));
  });

  it('summarizeCost: lines in estimate.walls only, never the vendor total or low/mid/high; a dark switch keeps the price', () => {
    const scene = SceneDocumentSchema.parse({ ...emptyScene('room'), designZones: [gap()], lighting: { preset: 'DAYLIGHT', fixtureItemId: null, builtInLedOn: false } });
    const cost = summarizeCost(scene, new Map(), room(), new Map(), undefined, { estimate: RENODA_REFERENCE_CARD_V1 });
    expect(cost.estimate!.walls!.lines.map((l) => l.kind)).toEqual(['lightLine']);
    expect(cost.estimate!.walls!.mid).toBe(2 * metre('SHADOW_GAP'));
    expect([cost.estimate!.low, cost.estimate!.mid, cost.estimate!.high, cost.total]).toEqual([0, 0, 0, 0]);
  });
});

describe('snap', () => {
  const walls = [{ id: 'w0' }, { id: 'w1' }, { id: 'w2' }, { id: 'w3' }];
  it('spans, offset and slot ends to 1 cm, the slot width to 1 mm; on the grid the same array comes back', () => {
    const zones = zonesOf([washer({ from: 0.5049, to: 2.4951, offset: 0.3049 }), slot([1.004, 1.006], [3.0049, 1], { width: 0.0504 })]);
    const out = snapDesignZones(zones, room().floorPolygon, walls)! as unknown as LightLine[];
    expect(out[0]!.host).toMatchObject({ from: 0.5, to: 2.5, offset: 0.3 });
    expect(out[1]).toMatchObject({ width: 0.05, host: { a: [1, 1.01], b: [3, 1] } });
    const again = zonesOf(out);
    expect(snapDesignZones(again, room().floorPolygon, walls)).toBe(again);
  });
});
