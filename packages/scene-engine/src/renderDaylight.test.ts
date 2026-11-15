import { describe, expect, it } from 'vitest';
import { type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { CEILING_EDGE_THICKNESS } from './extrude';
import {
  GLAZED_DOOR_MIN_FILL,
  resolveExterior,
  WINDOW_FILL_CURTAIN_FACTOR,
  WINDOW_FILL_GAIN,
  windowFillLights,
} from './lighting';
import { kelvinToLinearRgb, linearLuminance } from './photometry';
import {
  openingEmission,
  openingIlluminanceLux,
  RENDER_MOON_CCT_K,
  RENDER_MOON_LUX,
  RENDER_MOON_SKY_LUX,
  RENDER_SKY_CCT_K,
  RENDER_SKY_LUX,
  RENDER_SKYLIGHT_INSET_M,
  RENDER_SUN_CCT_BY_PRESET,
  RENDER_SUN_PEAK_LUX,
  renderDaylight,
  renderExterior,
  type RenderWebFacts,
} from './renderDaylight';
import { renderLighting } from './renderLights';
import { kitFixtures, placed, prng, rectRoom, sceneOf } from './renderLightsTestKit';

type Opening = RoomDocument['openings'][number];
const opening = (id: string, type: Opening['type'], wallIndex: number, offset = 2, width = 2, height = 1.4): Opening => ({
  id,
  wallIndex,
  type,
  width,
  height,
  sillHeight: type === 'WINDOW' ? 0.9 : 0,
  offset,
  swing: type === 'DOOR' ? 'INWARD_LEFT' : 'NONE',
});
const roomWith = (...openings: Opening[]): RoomDocument => ({ ...rectRoom(), openings });
// Sun due north (azimuth 0 = toward -z), 30 degrees up: wall 0 (z = 0, inward normal +z) faces it, wall 2 has its back to it.
const NORTH_30 = { azimuth: 0, elevation: 30, intensity: 1 };
const sceneWith = (lighting: Partial<SceneDocument['lighting']> = {}, extra: Partial<SceneDocument> = {}) => sceneOf([], { preset: 'DAYLIGHT', exterior: NORTH_30, ...lighting }, extra);
const day = (room: RoomDocument, scene: SceneDocument = sceneWith(), webFacts?: RenderWebFacts) => renderDaylight({ room, scene, ...(webFacts ? { webFacts } : {}) });
const byId = (d: ReturnType<typeof renderDaylight>, id: string) => d.openings.find((o) => o.id === id);

describe('renderExterior: presets to physical values', () => {
  it('sun illuminance is 100 000 lux * sin(elevation) * the user multiplier (linear), sky 15 000 lux * multiplier', () => {
    const at = (elevation: number, intensity: number) => renderExterior({ preset: 'DAYLIGHT', exterior: { azimuth: 180, elevation, intensity } });
    // Hand-computed: E_n = 100 000 * 0.7^((1 / sin el)^0.678 - 1); sky = 15 000 * (0.2 + 0.8 sin el).
    expect(at(5, 1).sun.illuminanceLux).toBeCloseTo(22_121.0868, 3);
    expect(at(30, 1).sun.illuminanceLux).toBeCloseTo(80_736.7339, 3);
    expect(at(60, 1).sun.illuminanceLux).toBeCloseTo(96_412.2305, 3);
    expect(at(90, 1).sun.illuminanceLux).toBeCloseTo(RENDER_SUN_PEAK_LUX, 6);
    expect(at(5, 1).sky.illuminanceLux).toBeCloseTo(4_045.8689, 3);
    expect(at(30, 1).sky.illuminanceLux).toBeCloseTo(9_000, 6);
    expect(at(60, 1).sky.illuminanceLux).toBeCloseTo(13_392.3048, 3);
    expect(at(90, 1).sky.illuminanceLux).toBeCloseTo(RENDER_SKY_LUX, 6);
    // The user multiplier is linear on both.
    expect(at(30, 2).sun.illuminanceLux).toBeCloseTo(2 * 80_736.7339, 3);
    expect(at(30, 0.5).sun.illuminanceLux).toBeCloseTo(0.5 * 80_736.7339, 3);
    expect(at(30, 3).sun.illuminanceLux).toBeCloseTo(3 * 80_736.7339, 3);
    expect(at(30, 2).sky.illuminanceLux).toBeCloseTo(18_000, 6);
    expect(at(30, 1)).toMatchObject({ on: true, mode: 'SUN', multiplier: 1 });
    expect(at(30, 1).sun.azimuthDeg).toBe(180);
    // toSun is the exterior's own vector: azimuth 180 is +z, 30 degrees up.
    expect(at(30, 1).sun.toSun[0]).toBeCloseTo(0, 9);
    expect(at(30, 1).sun.toSun[1]).toBeCloseTo(0.5, 9);
    expect(at(30, 1).sun.toSun[2]).toBeCloseTo(Math.cos(Math.PI / 6), 9);
    expect(at(30, 1).sun.direction.map((v) => v + 0)).toEqual(at(30, 1).sun.toSun.map((v) => -v + 0));
  });

  it('a stored colour temperature is the sun CCT; absent is the daylight white', () => {
    expect(renderExterior({ preset: 'DAYLIGHT', exterior: { ...NORTH_30, colorTemp: 3000 } }).sun.cctK).toBe(3000);
    expect(renderExterior({ preset: 'DAYLIGHT', exterior: NORTH_30 }).sun.cctK).toBe(RENDER_SUN_CCT_BY_PRESET.DAYLIGHT);
    expect(renderExterior({ preset: 'DAYLIGHT', exterior: NORTH_30 }).sky.cctK).toBe(RENDER_SKY_CCT_K);
    expect(linearLuminance(renderExterior({ preset: 'DAYLIGHT', exterior: NORTH_30 }).sun.colour)).toBeCloseTo(1, 9);
  });

  it('the four legacy presets keep their sun / 1.6 multiplier and get a CCT each; DIM is dim but ON', () => {
    const preset = (p: 'DAYLIGHT' | 'WARM_EVENING' | 'COOL_WHITE' | 'DIM') => renderExterior({ preset: p });
    expect(preset('DAYLIGHT')).toMatchObject({ multiplier: 1, on: true, mode: 'SUN' });
    expect(preset('WARM_EVENING').multiplier).toBeCloseTo(0.4 / 1.6, 12);
    expect(preset('COOL_WHITE').multiplier).toBeCloseTo(1.1 / 1.6, 12);
    expect(preset('DIM').multiplier).toBeCloseTo(0.15 / 1.6, 12);
    expect(preset('DIM').on).toBe(true);
    const skyOf = (p: 'WARM_EVENING' | 'DIM') => RENDER_SKY_LUX * (0.2 + 0.8 * Math.sin((resolveExterior({ preset: p }).elevation * Math.PI) / 180)) * preset(p).multiplier;
    expect(preset('WARM_EVENING').sky.illuminanceLux).toBeCloseTo(skyOf('WARM_EVENING'), 6);
    expect(preset('DIM').sky.illuminanceLux).toBeCloseTo(skyOf('DIM'), 6);
    expect(preset('WARM_EVENING').sun.cctK).toBe(3200);
    expect(preset('COOL_WHITE').sun.cctK).toBe(6500);
    expect(preset('DIM').sun.cctK).toBe(6000);
    expect(preset('DAYLIGHT').sun.cctK).toBe(5500);
    // Legacy sun elevation comes from the preset direction exactly as the live exterior does.
    for (const p of ['DAYLIGHT', 'WARM_EVENING', 'COOL_WHITE', 'DIM'] as const) expect(preset(p).sun.elevationDeg).toBe(resolveExterior({ preset: p }).elevation);
  });

  it('on/off is the live gate: sunIntensity > 0 only', () => {
    expect(renderExterior({ preset: 'DAYLIGHT', exterior: { ...NORTH_30, intensity: 0 } })).toMatchObject({ on: false, multiplier: 0 });
    expect(renderExterior({ preset: 'DAYLIGHT', exterior: { ...NORTH_30, intensity: 0.001 } }).on).toBe(true);
    for (const lighting of [{ preset: 'DAYLIGHT' as const }, { preset: 'DIM' as const }, { preset: 'DAYLIGHT' as const, exterior: { ...NORTH_30, intensity: 0 } }, { preset: 'DAYLIGHT' as const, exterior: { ...NORTH_30, mode: 'MOON' as const, intensity: 0.1 } }])
      expect(renderExterior(lighting).on).toBe(resolveExterior(lighting).sunIntensity > 0);
  });

  it('MOON: 0.2 lux and 4100 K at the night preset (0.1); the multiplier is linear; a stored non-preset colour wins', () => {
    const moon = (intensity: number, colorTemp?: number) => renderExterior({ preset: 'DAYLIGHT', exterior: { azimuth: 90, elevation: 40, intensity, mode: 'MOON', ...(colorTemp === undefined ? {} : { colorTemp }) } });
    expect(moon(0.1, 6500)).toMatchObject({ on: true, mode: 'MOON' });
    expect(moon(0.1, 6500).sun.illuminanceLux).toBeCloseTo(RENDER_MOON_LUX, 12);
    expect(moon(0.1, 6500).sky.illuminanceLux).toBeCloseTo(RENDER_MOON_SKY_LUX, 12);
    expect(moon(0.1, 6500).sun.cctK).toBe(RENDER_MOON_CCT_K);
    expect(moon(0.1).sun.cctK).toBe(4100);
    expect(moon(0.2).sun.illuminanceLux).toBeCloseTo(2 * RENDER_MOON_LUX, 12);
    expect(moon(0.1, 3000).sun.cctK).toBe(3000);
    // No elevation dependence for the moon, and it is a million times dimmer than the sun.
    expect(renderExterior({ preset: 'DAYLIGHT', exterior: { azimuth: 90, elevation: 80, intensity: 0.1, mode: 'MOON' } }).sun.illuminanceLux).toBe(RENDER_MOON_LUX);
    expect(moon(0.1).sun.illuminanceLux).toBeLessThan(1e-3 * RENDER_SUN_PEAK_LUX);
  });
});

describe('renderDaylight: openings are the emitters', () => {
  it('a sealed room has no daylight emitter whatever the sun is (light-tightness)', () => {
    const d = day(roomWith());
    expect(d.on).toBe(true);
    expect(d.sun.illuminanceLux).toBeGreaterThan(40_000);
    expect(d.openings).toEqual([]);
  });

  it('a window: a rect just inside the wall, facing in, full transmission, four corners', () => {
    const d = day(roomWith(opening('w', 'WINDOW', 0, 2, 2, 1.4)));
    const w = byId(d, 'w')!;
    expect(w).toMatchObject({ kind: 'WINDOW', width: 2, height: 1.4, transmission: 1 });
    expect(w.normal.map((v) => v + 0)).toEqual([0, 0, 1]);
    expect(w.center[0]).toBeCloseTo(3, 9);
    expect(w.center[1]).toBeCloseTo(0.9 + 0.7, 9);
    expect(w.center[2]).toBeCloseTo(0.02, 9);
    expect(Math.abs(w.axis[0])).toBeCloseTo(1, 9);
    expect(w.corners).toHaveLength(4);
    const ys = w.corners.map((c) => c[1]);
    expect(Math.min(...ys)).toBeCloseTo(0.9, 9);
    expect(Math.max(...ys)).toBeCloseTo(2.3, 9);
    const xs = w.corners.map((c) => c[0]);
    expect(Math.min(...xs)).toBeCloseTo(2, 9);
    expect(Math.max(...xs)).toBeCloseTo(4, 9);
  });

  it('the opening emission in nits is transmission * (sky share + direct sun) / pi, by hand', () => {
    const d = day(roomWith(opening('front', 'WINDOW', 0), opening('back', 'WINDOW', 2)));
    const front = byId(d, 'front')!;
    const back = byId(d, 'back')!;
    // At 30 degrees: sun 80 736.7339 lux, sky 9 000 lux. front faces the sun: outward (0,0,-1), toSun (0, 0.5, -0.866): direct sun * 0.866 + vertical sky / 2.
    expect(openingIlluminanceLux(d, front)).toBeCloseTo(80_736.7339 * Math.cos(Math.PI / 6) + 4_500, 2);
    expect(openingEmission(d, front).nits).toBeCloseTo((80_736.7339 * Math.cos(Math.PI / 6) + 4_500) / Math.PI, 2);
    // back has its back to the sun: only the sky dome.
    expect(openingIlluminanceLux(d, back)).toBeCloseTo(4_500, 6);
    expect(openingEmission(d, back).nits).toBeCloseTo(4_500 / Math.PI, 6);
    expect(linearLuminance(openingEmission(d, front).colour)).toBeCloseTo(1, 9);
    // The sunny side is warmer than the shaded one, which is the sky's own colour.
    kelvinToLinearRgb(RENDER_SKY_CCT_K).forEach((v, i) => expect(openingEmission(d, back).colour[i]).toBeCloseTo(v, 9));
    expect(openingEmission(d, front).colour[0]).toBeGreaterThan(openingEmission(d, back).colour[0]);
  });

  it('ONE model, no double counting: the interior daylight flux is the sum over the openings and nothing else', () => {
    const area = (o: { width: number; height: number }) => o.width * o.height;
    const flux = (d: ReturnType<typeof renderDaylight>) => d.openings.reduce((sum, o) => sum + openingEmission(d, o).nits * Math.PI * area(o), 0);
    const one = day(roomWith(opening('a', 'WINDOW', 0, 1, 2, 1.4)));
    const two = day(roomWith(opening('a', 'WINDOW', 0, 1, 2, 1.4), opening('b', 'WINDOW', 2, 1, 1, 1)));
    expect(flux(day(roomWith()))).toBe(0);
    expect(flux(two) - flux(one)).toBeCloseTo(openingEmission(two, byId(two, 'b')!).nits * Math.PI * 1, 6);
    // The whole inventory carries no other daylight source: only fixture lights and these openings.
    const all = renderLighting({ room: roomWith(opening('a', 'WINDOW', 0)), scene: sceneWith(), fixtures: kitFixtures });
    expect(all.lights).toEqual([]);
    expect(all.daylight.openings.map((o) => o.id)).toEqual(['a']);
  });

  it('an exterior that is off, or a design whose lighting cannot be read, has no emitters and never throws', () => {
    expect(day(roomWith(opening('w', 'WINDOW', 0)), sceneWith({ exterior: { ...NORTH_30, intensity: 0 } })).openings).toEqual([]);
    const garbage = sceneOf([], { preset: 'BOGUS' as never, fixtureItemId: null });
    const d = day(roomWith(opening('w', 'WINDOW', 0)), garbage);
    expect(d).toMatchObject({ on: false, openings: [] });
    expect(Number.isFinite(d.sun.illuminanceLux)).toBe(true);
    const nan = day(roomWith(opening('w', 'WINDOW', 0)), sceneWith({ exterior: { azimuth: Number.NaN, elevation: Number.NaN, intensity: Number.NaN } }));
    expect(nan.openings.length === 0 || nan.on).toBe(true);
    expect(() => day({ ...roomWith(opening('w', 'WINDOW', 99)) })).not.toThrow();
  });
});

describe('renderDaylight: web facts', () => {
  const win = opening('w', 'WINDOW', 0, 2, 2, 1.4);
  const door = opening('d', 'DOOR', 0, 4.5, 0.9, 2.1);
  const curtain = placed('c1', 'sconce', 3, 0, 0.22, { anchor: 'FLOOR' });
  const rails = [{ id: 'r1', wallIndex: 0, offset: 1.85, length: 2.3, height: 2.45 }];

  it('a curtain on a rail over a window passes WINDOW_FILL_CURTAIN_FACTOR; off the rail it does not count', () => {
    const scene = sceneOf([curtain], { preset: 'DAYLIGHT', exterior: NORTH_30 }, { curtainRails: rails });
    const room = roomWith(win);
    expect(byId(day(room, scene), 'w')!.transmission).toBe(1);
    expect(byId(day(room, scene, { curtains: new Map([['c1', 1.4]]) }), 'w')!.transmission).toBeCloseTo(WINDOW_FILL_CURTAIN_FACTOR, 12);
    // LV-8i: the factors are exposed apart and their product is the transmission (a window has no glass factor).
    const curtained = byId(day(room, scene, { curtains: new Map([['c1', 1.4]]) }), 'w')!;
    expect(curtained.curtainFactor).toBeCloseTo(WINDOW_FILL_CURTAIN_FACTOR, 12);
    expect(curtained.glassFactor).toBe(1);
    expect(byId(day(room, scene), 'w')).toMatchObject({ curtainFactor: 1, glassFactor: 1, transmission: 1 });
    const noRail = sceneOf([curtain], { preset: 'DAYLIGHT', exterior: NORTH_30 });
    expect(byId(day(room, noRail, { curtains: new Map([['c1', 1.4]]) }), 'w')!.transmission).toBe(1);
  });

  it('a layered rail multiplies the roles of its closed layers (BLACKOUT lets 8 %)', () => {
    const scene = sceneOf([curtain], { preset: 'DAYLIGHT', exterior: NORTH_30 }, { curtainRails: [{ ...rails[0]!, layers: [{ itemId: 'c1', open: 0 }] }] });
    const facts = (role: 'SHEER' | 'DRAPE' | 'BLACKOUT'): RenderWebFacts => ({ curtains: new Map([['c1', 1.4]]), curtainRoles: new Map([['c1', role]]) });
    expect(byId(day(roomWith(win), scene, facts('SHEER')), 'w')!.transmission).toBeCloseTo(0.75, 12);
    expect(byId(day(roomWith(win), scene, facts('DRAPE')), 'w')!.transmission).toBeCloseTo(0.35, 12);
    expect(byId(day(roomWith(win), scene, facts('BLACKOUT')), 'w')!.transmission).toBeCloseTo(0.08, 12);
  });

  it('a procedural door admits daylight only when GLAZED or open', () => {
    const room = roomWith(win, door);
    expect(byId(day(room), 'd')).toBeUndefined();
    const glazed = sceneWith({}, { openings: [{ openingId: 'd', style: 'GLAZED' }] });
    expect(byId(day(room, glazed), 'd')).toMatchObject({ kind: 'DOOR', transmission: 1 });
    expect(byId(day(room, sceneWith(), { openDoors: { d: true } }), 'd')).toMatchObject({ kind: 'DOOR', transmission: 1 });
    expect(byId(day(room, sceneWith(), { openDoors: { d: false } }), 'd')).toBeUndefined();
  });

  it('a fitted door product counts through its glass share, floored at GLAZED_DOOR_MIN_FILL; open it is full', () => {
    const room = roomWith(door);
    const scene = sceneWith({}, { openings: [{ openingId: 'd', productId: '11111111-1111-4111-8111-111111111111' }] });
    const fitted: RenderWebFacts = { fittedOpeningIds: new Set(['d']), glazedOpenings: new Map([['d', 0.4]]) };
    expect(byId(day(room, scene, fitted), 'd')!.transmission).toBeCloseTo(0.4, 12);
    expect(byId(day(room, scene, fitted), 'd')).toMatchObject({ glassFactor: expect.closeTo(0.4, 12), curtainFactor: 1 });
    expect(byId(day(room, scene, { ...fitted, glazedOpenings: new Map([['d', 0.05]]) }), 'd')!.transmission).toBeCloseTo(GLAZED_DOOR_MIN_FILL, 12);
    // A fitted door with no glass (model loaded, none found) lets nothing in while shut.
    expect(byId(day(room, scene, { fittedOpeningIds: new Set(['d']) }), 'd')).toBeUndefined();
    expect(byId(day(room, scene, { ...fitted, openDoors: { d: true } }), 'd')!.transmission).toBe(1);
    expect(byId(day(room, scene, { ...fitted, openDoors: { d: true }, openGlazedOpenings: new Map([['d', 0.6]]) }), 'd')!.transmission).toBeCloseTo(0.6, 12);
  });

  it('mirrors windowFillLights exactly: the same openings, and intensity = gain * sun * facing * transmission', () => {
    const rnd = prng(7);
    for (let n = 0; n < 60; n += 1) {
      const openings = [opening('a', 'WINDOW', 0, 1, 1.5), opening('b', 'WINDOW', 1, 1, 1), opening('c', 'DOOR', 2, 1, 0.9, 2.1), opening('e', 'OPENING', 3, 1, 1, 2), opening('f', 'DOOR', 0, 4, 0.9, 2.1)];
      const room = roomWith(...openings.filter(() => rnd() < 0.8));
      const exterior = { azimuth: rnd() * 360, elevation: 5 + rnd() * 85, intensity: rnd() * 3 };
      const scene = sceneOf([curtain], { preset: 'DAYLIGHT', exterior }, { curtainRails: rails, ...(rnd() < 0.5 ? { openings: [{ openingId: 'c', style: 'GLAZED' as const }] } : {}) });
      const facts: RenderWebFacts = {
        ...(rnd() < 0.5 ? { curtains: new Map([['c1', 1.4]]) } : {}),
        ...(rnd() < 0.5 ? { openDoors: { f: true } } : {}),
        ...(rnd() < 0.4 ? { fittedOpeningIds: new Set(['c', 'f']), glazedOpenings: new Map([['f', rnd()]]) } : {}),
      };
      const live = resolveExterior(scene.lighting);
      const fills = windowFillLights(room, scene, live, { max: 99, ...facts });
      const inv = day(room, scene, facts);
      expect(inv.on).toBe(live.sunIntensity > 0);
      expect(inv.openings.map((o) => o.id).sort()).toEqual(inv.on ? fills.map((f) => f.openingId).sort() : []);
      for (const fill of fills) {
        const mine = byId(inv, fill.openingId)!;
        expect(fill.intensity).toBeCloseTo(WINDOW_FILL_GAIN * live.sunIntensity * fill.facing * mine.transmission, 9);
        expect([mine.width, mine.height]).toEqual([fill.width, fill.height]);
        expect(mine.center).toEqual(fill.position);
        expect(mine.curtainFactor * mine.glassFactor).toBeCloseTo(mine.transmission, 12);
        expect(mine.normal).toEqual(fill.direction);
      }
    }
  });

  it('uses effectiveRoom: a design layer changes nothing about the openings the live view lights', () => {
    const room = roomWith(win);
    const layered = sceneWith({}, { designZones: [{ id: 'f1', kind: 'FLOOR_ZONE', polygon: [[0, 0], [2, 0], [2, 2], [0, 2]], finish: { key: 'floor/oak-light' } } as never] });
    expect(day(room, layered).openings).toEqual(day(room, sceneWith()).openings);
  });
});

describe('renderDaylight: exposure of an opening', () => {
  it('a window and a skylight are OUTSIDE; a door and a passage are UNKNOWN (no inside/outside field exists) and still emit like the live fills', () => {
    const room = roomWith(opening('w', 'WINDOW', 0), opening('d', 'DOOR', 1, 1, 0.9, 2.1), opening('p', 'OPENING', 2, 1, 1, 2));
    const scene = sceneWith({}, { openings: [{ openingId: 'd', style: 'GLAZED' }], designZones: [{ id: 's', kind: 'CEILING_OPENING', x: 3, z: 2.5, width: 1, depth: 0.8, rotationY: 0, wellDepth: 0.2, host: 'ROOF' }] as never });
    const d = day(room, scene, { openDoors: { p: true } });
    expect(Object.fromEntries(d.openings.map((o) => [o.id, o.exposure]))).toEqual({ w: 'OUTSIDE', d: 'UNKNOWN', p: 'UNKNOWN', s: 'OUTSIDE' });
    // An open interior door emits full daylight (transmission 1), as `windowFillLights` does today.
    const open = day(roomWith(opening('d', 'DOOR', 1, 1, 0.9, 2.1)), sceneWith(), { openDoors: { d: true } });
    expect(open.openings[0]).toMatchObject({ exposure: 'UNKNOWN', transmission: 1 });
  });
});

describe('renderDaylight: skylights', () => {
  const sky = (id: string, over: object = {}) => ({ id, kind: 'CEILING_OPENING' as const, x: 3, z: 2.5, width: 1, depth: 0.8, rotationY: 0, wellDepth: 0.2, host: 'ROOF' as const, ...over });
  const skyScene = (...zones: object[]) => sceneWith({}, { designZones: zones as never });

  it('a skylight is a rect under the glass facing down, at ceiling + slab + well depth', () => {
    const d = day(roomWith(), skyScene(sky('s')));
    const s = byId(d, 's')!;
    expect(s).toMatchObject({ kind: 'SKYLIGHT', normal: [0, -1, 0], width: 1, height: 0.8, transmission: 1 });
    expect(s.center[0]).toBeCloseTo(3, 9);
    expect(s.center[2]).toBeCloseTo(2.5, 9);
    expect(s.center[1]).toBeCloseTo(2.7 + CEILING_EDGE_THICKNESS + 0.2 - RENDER_SKYLIGHT_INSET_M, 9);
    // Skylight illuminance: the whole dome plus the sun on a horizontal face (sin elevation).
    expect(openingIlluminanceLux(d, s)).toBeCloseTo(9_000 + 80_736.7339 * 0.5, 2);
  });

  it('a rotated footprint turns the axis; the corners span the footprint', () => {
    const s = byId(day(roomWith(), skyScene(sky('s', { rotationY: Math.PI / 2 }))), 's')!;
    expect(s.axis[0]).toBeCloseTo(0, 9);
    expect(Math.abs(s.axis[2])).toBeCloseTo(1, 9);
    const zs = s.corners.map((c) => c[2]);
    expect(Math.max(...zs) - Math.min(...zs)).toBeCloseTo(1, 9);
  });

  it('the live gate: COVERED or a failed slab cut let nothing in; TOP, UNKNOWN, null and absent do', () => {
    const room = roomWith();
    const scene = skyScene(sky('s'));
    expect(day(room, scene, { ceilingExposure: 'COVERED' }).openings).toEqual([]);
    expect(day(room, scene, { skylightCutFailed: true }).openings).toEqual([]);
    for (const ceilingExposure of ['TOP', 'UNKNOWN', null, undefined] as const) expect(day(room, scene, { ceilingExposure }).openings.map((o) => o.id)).toEqual(['s']);
    expect(day(room, sceneWith({ exterior: { ...NORTH_30, intensity: 0 } }, { designZones: [sky('s')] as never })).openings).toEqual([]);
  });

  it('windows and skylights are listed together, the skylights last in id order', () => {
    const d = day(roomWith(opening('w', 'WINDOW', 0)), skyScene(sky('s2', { x: 4.5 }), sky('s1', { x: 1.5 })));
    expect(d.openings.map((o) => o.id)).toEqual(['w', 's1', 's2']);
  });

  it('MOON and DIM still emit (dimly); the numbers follow the preset', () => {
    const room = roomWith(opening('w', 'WINDOW', 0));
    const moon = day(room, sceneWith({ exterior: { azimuth: 0, elevation: 30, intensity: 0.1, mode: 'MOON', colorTemp: 6500 } }));
    expect(moon.mode).toBe('MOON');
    expect(moon.openings).toHaveLength(1);
    expect(openingEmission(moon, moon.openings[0]!).nits).toBeLessThan(0.1);
    const dim = day(room, sceneOf([], { preset: 'DIM', fixtureItemId: null }));
    expect(dim.openings).toHaveLength(1);
    expect(dim.sky.illuminanceLux).toBeCloseTo(RENDER_SKY_LUX * (0.2 + 0.8 * Math.sin((resolveExterior({ preset: 'DIM' }).elevation * Math.PI) / 180)) * (0.15 / 1.6), 6);
  });
});
