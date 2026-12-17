import { readFileSync, writeFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { type CapturedObject, type FixtureLight, type PlacedItem, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { DEFAULT_SPOT_PRODUCT_ID, SPOT_LUMEN_BY_PRODUCT_ID } from './defaultSpotProduct';
import { fixtureDrafts, lightBudget, litIdsOf, resolveFixtureLights, WINDOW_FILL_CURTAIN_FACTOR } from './lighting';
import { type RenderWebFacts } from './renderDaylight';
import { kelvinToLinearRgb, linearLuminance, renderEmission, DEFAULT_LAMP_CCT_K } from './photometry';
import {
  RENDER_EMITTER_KIND,
  RENDER_EMITTER_OFFSET_M,
  RENDER_HOUSING_BY_TYPE,
  RENDER_LUMENS_BY_TYPE,
  renderLighting,
  renderLights,
  type RenderLight,
} from './renderLights';
import { capturedObject, kitFixtures, lRoom, placed, randomScene, rectRoom, sceneOf } from './renderLightsTestKit';

const GOLDEN = resolve(__dirname, '__golden__/render-lights-reference.json');
const WIDE_SPOT = DEFAULT_SPOT_PRODUCT_ID; // 1000 lm product, beam options 24/36/60/100, accepts OPAL/HONEYCOMB/SPREAD/OVAL/WASH
const CYLINDER_SPOT = 'de949bd5-8ccc-5ac6-a279-f5405b304d73'; // spot-cyl-90: 800 lm

const inventory = (items: PlacedItem[], lighting: Partial<SceneDocument['lighting']> = {}, room: RoomDocument = rectRoom(), extra: Partial<SceneDocument> = {}): RenderLight[] =>
  renderLights({ room, scene: sceneOf(items, lighting, extra), fixtures: kitFixtures });
const one = (lights: RenderLight[], id: string): RenderLight => {
  const light = lights.find((l) => l.id === id);
  if (!light) throw new Error(`no light ${id}`);
  return light;
};
const fixture = (itemId: string, extra: Partial<FixtureLight> = {}): FixtureLight => ({ itemId, on: true, intensity: 1, ...extra });
const ids = (lights: readonly { id: string }[]) => lights.map((l) => l.id);

describe('renderLights: one inventory per fixture type', () => {
  it('CHANDELIER: a ring within the lamp body using the default chandelier profile', () => {
    const light = one(inventory([placed('c', 'chandelier', 3, 2.7, 2.5)]), 'c');
    expect(light).toMatchObject({ kind: 'POINT', fixtureType: 'CHANDELIER', lumens: RENDER_LUMENS_BY_TYPE.CHANDELIER, profileId: 'chandelier', cctK: 2700, estimated: true, captured: false, defaultSpot: false });
    expect(light.position[1]).toBeCloseTo(2.7 - 0.65 + 0.65 * 0.24, 9);
    expect(light.direction).toEqual([0, -1, 0]);
    expect(light.size).toEqual({ width: 0, height: 0 });
    expect(light.beamDeg).toBeUndefined();
  });

  it('PENDANT: a disc under its shade, facing down', () => {
    const light = one(inventory([placed('p', 'pendant', 3, 2.7, 2.5)]), 'p');
    expect(light).toMatchObject({ kind: 'AREA_DISC', lumens: 800, direction: [0, -1, 0], size: { width: 0.4, height: 0.4 } });
    expect(light.position[1]).toBeCloseTo(2.7 - 0.05 - 0.02, 9);
  });

  it('SPOT: a cone with the legacy 100 degree beam and the lens size of the body', () => {
    const light = one(inventory([placed('s', 'spotPlain', 3, 2.7, 2.5)]), 's');
    expect(light).toMatchObject({ kind: 'SPOT', lumens: 500, beamDeg: 100, direction: [0, -1, 0], estimated: true });
    expect(light.size.width).toBeCloseTo(0.09, 9);
    // Flush: the emitter is the lens plane plus the live profile's 2 cm (clearance 0), not the whole body height on top of that.
    expect(light.position[1]).toBeCloseTo(2.7 - 0.02 - RENDER_EMITTER_OFFSET_M.SPOT, 9);
    expect(light.housing).toBe('FLUSH');
  });

  it('FLOOR_LAMP and TABLE_LAMP: a point near the top of the lamp, shining up', () => {
    const floor = one(inventory([placed('f', 'floor', 1, 0, 1), placed('t', 'table', 2, 0.7, 2)]), 'f');
    expect(floor).toMatchObject({ kind: 'POINT', lumens: 1000, direction: [0, 1, 0] });
    expect(floor.position[1]).toBeCloseTo(1.7 - 0.12, 9);
    const table = one(inventory([placed('t', 'table', 2, 0.7, 2)]), 't');
    expect(table).toMatchObject({ kind: 'POINT', lumens: 450, direction: [0, 1, 0] });
    expect(table.position[1]).toBeCloseTo(0.7 + 0.5 - 0.08, 9);
  });

  it('SCONCE: a point 12 cm out from the wall plus the housing offset, facing into the room', () => {
    const light = one(inventory([placed('w', 'sconce', 2, 1.6, 0)]), 'w');
    expect(light).toMatchObject({ kind: 'POINT', lumens: 400 });
    expect(light.direction[0]).toBeCloseTo(0, 9);
    expect(light.direction[2]).toBeCloseTo(1, 9);
    expect(light.position[2]).toBeCloseTo(0.12 + RENDER_EMITTER_OFFSET_M.SCONCE, 9);
  });

  it('PANEL: a rect of the body size, facing down; a wall panel faces the room', () => {
    const ceiling = one(inventory([placed('p', 'panel', 3, 2.7, 2.5)]), 'p');
    expect(ceiling).toMatchObject({ kind: 'AREA_RECT', lumens: 3600, direction: [0, -1, 0], size: { width: 0.6, height: 0.6 } });
    expect(renderEmission(ceiling)).toMatchObject({ nits: expect.closeTo(3600 / (Math.PI * 0.36), 6) });
    const wall = one(inventory([placed('pw', 'panelWall', 3, 1.2, 0)]), 'pw');
    expect(wall.size).toEqual({ width: 0.6, height: 0.4 });
    expect(wall.direction[2]).toBeCloseTo(1, 9);
    expect(wall.position[1]).toBeCloseTo(1.2 + 0.4 / 2, 9);
  });

  it('LINEAR: ONE line per fixture (the live split in two is not used), lumens per metre of its length', () => {
    const lights = inventory([placed('a', 'linearShort', 1, 2.7, 1), placed('b', 'linearLong', 3, 2.7, 3), placed('c', 'linearDepth', 5, 2.7, 3), placed('d', 'linearWall', 3, 0.5, 0)]);
    expect(lights).toHaveLength(4);
    expect(one(lights, 'a')).toMatchObject({ kind: 'LINE', lumens: 1800 * 0.8, size: { width: 0.8, height: 0.02 }, axis: [1, 0, -0] });
    expect(one(lights, 'b')).toMatchObject({ kind: 'LINE', lumens: 1800 * 1.8, size: { width: 1.8, height: 0.02 } });
    // A body longer in depth runs along the item's local Z; a wall line stands upright.
    expect(one(lights, 'c').axis.map((v) => Math.round(v))).toEqual([0, 0, 1]);
    expect(one(lights, 'd')).toMatchObject({ lumens: 1800 * 1.6, size: { width: 1.6 } });
    expect(one(lights, 'd').axis.map((v) => Math.round(v))).toEqual([0, 1, 0]);
    // The axis is always across the direction.
    for (const light of lights) expect(Math.abs(light.axis[0] * light.direction[0] + light.axis[1] * light.direction[1] + light.axis[2] * light.direction[2])).toBeLessThan(1e-9);
  });

  it('LED_STRIP: a strip along its longest size, lumens per metre', () => {
    const light = one(inventory([placed('l', 'strip', 3, 2.7, 3)]), 'l');
    expect(light).toMatchObject({ kind: 'STRIP', lumens: 600 * 2, size: { width: 2, height: 0.02 } });
    expect(light.position[1]).toBeCloseTo(2.7 + 0.01 - (0.02 + RENDER_EMITTER_OFFSET_M.LED_STRIP), 9);
  });

  it('the emitter sits outside its own body along the aim (shaded lamps stay inside their shade by design)', () => {
    const items = [
      placed('spot', 'spotPlain', 3, 2.7, 2.5), placed('panel', 'panel', 1, 2.7, 1, { rotationY: 0.4 }), placed('panelW', 'panelWall', 3, 1.2, 0), placed('lin', 'linearShort', 2, 2.7, 3),
      placed('linW', 'linearWall', 5, 0.5, 0), placed('strip', 'strip', 3, 2.7, 4), placed('sconce', 'sconce', 2, 1.6, 0), placed('pend', 'pendant', 4, 2.7, 3),
    ];
    const scene = sceneOf(items);
    const lights = renderLights({ room: rectRoom(), scene, fixtures: kitFixtures });
    const drafts = new Map(fixtureDrafts({ room: rectRoom(), scene, fixtures: kitFixtures }).map((d) => [d.itemId, d]));
    expect(lights).toHaveLength(items.length);
    // Draft position at the body's centre or back (a strip, a wall panel/line): the full extent is added.
    const inside = new Set(['strip', 'panelW', 'linW']);
    for (const light of lights) {
      const draft = drafts.get(light.id)!;
      const moved = light.position.reduce((sum, v, i) => sum + (v - draft.position[i]!) * light.direction[i]!, 0);
      const x = [Math.cos(draft.rotationY), 0, -Math.sin(draft.rotationY)];
      const z = [Math.sin(draft.rotationY), 0, Math.cos(draft.rotationY)];
      const dot = (a: number[], b: number[]) => Math.abs(a[0]! * b[0]! + a[1]! * b[1]! + a[2]! * b[2]!);
      const extent = dot(light.direction, x) * draft.size.width + Math.abs(light.direction[1]) * draft.size.height + dot(light.direction, z) * draft.size.depth;
      expect(moved).toBeCloseTo(RENDER_EMITTER_OFFSET_M[light.fixtureType] + (inside.has(light.id) ? extent : 0), 9);
    }
  });

  it('a recessed spot (item origin at the ceiling plane): the emitter is just below the ceiling, within 2 cm of the lens', () => {
    const light = one(inventory([placed('r', 'spotPlain', 3, 2.7, 2.5)]), 'r');
    expect(light.position[1]).toBeLessThan(2.7);
    expect(2.7 - light.position[1]).toBeLessThanOrEqual(0.02 + 1e-9);
    // A surface spot standing proud (origin at its body bottom, 3.5 cm under the ceiling) lights from 2 cm under that, not under its whole body.
    const proud = one(inventory([placed('p', 'spotPlain', 3, 2.665, 2.5)]), 'p');
    expect(2.665 - proud.position[1]).toBeCloseTo(0.02, 9);
  });

  it('housing: flush types FLUSH, shaded lamps SHADE, every captured light PROXY; OPEN is reserved', () => {
    const lights = inventory(Object.keys(RENDER_HOUSING_BY_TYPE).map((type, n) => placed(`i${n}`, ({ SPOT: 'spotPlain', PANEL: 'panel', LINEAR: 'linearShort', LED_STRIP: 'strip', CHANDELIER: 'chandelier', PENDANT: 'pendant', FLOOR_LAMP: 'floor', TABLE_LAMP: 'table', SCONCE: 'sconce' } as Record<string, string>)[type]!, 1 + n * 0.5, 2.7, 1)));
    expect(Object.fromEntries(lights.map((l) => [l.fixtureType, l.housing]))).toEqual({
      SPOT: 'FLUSH', PANEL: 'FLUSH', LINEAR: 'FLUSH', LED_STRIP: 'FLUSH', CHANDELIER: 'SHADE', PENDANT: 'SHADE', FLOOR_LAMP: 'SHADE', TABLE_LAMP: 'SHADE', SCONCE: 'SHADE',
    });
    expect(Object.values(RENDER_HOUSING_BY_TYPE)).not.toContain('OPEN');
    const captured = renderLights({ room: { ...rectRoom(), capturedObjects: [capturedObject('s', 'lighting.spotlight', 2, 2.6, 2, 0.1), capturedObject('c', 'lighting.chandelier', 3, 1.5, 2, 0.5)] }, scene: sceneOf(), fixtures: kitFixtures });
    expect(captured.map((l) => l.housing)).toEqual(['PROXY', 'PROXY']);
  });

  it('spot penumbra: only for a spot with an explicit beam or optic, from spotOptics; never on other kinds', () => {
    const spot = (extra: Partial<FixtureLight> | undefined) => one(inventory([placed('s', WIDE_SPOT, 3, 2.7, 2.5), placed('p', 'panel', 1, 2.7, 1)], extra ? { fixtures: [fixture('s', extra)] } : {}), 's');
    expect(spot(undefined).penumbra).toBeUndefined();
    expect(spot({ angle: 30 }).penumbra).toBeUndefined();
    expect(spot({ beam: 36 }).penumbra).toBe(0.2);
    expect(spot({ beam: 60 }).penumbra).toBe(0.25);
    expect(spot({ beam: 36, optic: 'OPAL' }).penumbra).toBe(0.75);
    expect(spot({ beam: 36, optic: 'HONEYCOMB' }).penumbra).toBe(0.06);
    expect(one(inventory([placed('p', 'panel', 1, 2.7, 1)], {}), 'p').penumbra).toBeUndefined();
  });

  it('the kind and lumen tables cover every emitting type', () => {
    expect(Object.keys(RENDER_EMITTER_KIND).sort()).toEqual(Object.keys(RENDER_LUMENS_BY_TYPE).sort());
  });
});

describe('renderLights: overrides', () => {
  const spot = (extra: Partial<FixtureLight>) => one(inventory([placed('s', WIDE_SPOT, 3, 2.7, 2.5)], { fixtures: [fixture('s', extra)] }), 's');

  it('the intensity multiplier is linear on the lumens; 0 keeps the light in the inventory at 0 lm', () => {
    expect(spot({ intensity: 2 }).lumens).toBeCloseTo(2000, 9);
    expect(spot({ intensity: 0.5 }).lumens).toBeCloseTo(500, 9);
    expect(spot({ intensity: 0 }).lumens).toBe(0);
  });

  it('colorTemp sets the colour temperature; absent is 3000 K', () => {
    expect(spot({}).cctK).toBe(DEFAULT_LAMP_CCT_K);
    expect(spot({ colorTemp: 2700 }).cctK).toBe(2700);
    expect(spot({ colorTemp: 6500 }).cctK).toBe(6500);
  });

  it('beam sets the full angle when the product offers it, and the legacy `angle` (half) otherwise', () => {
    expect(spot({ beam: 36 }).beamDeg).toBeCloseTo(36, 9);
    // 77 is not one of the product's options: ignored, the legacy cone stands.
    expect(spot({ beam: 77 }).beamDeg).toBe(100);
    expect(spot({ angle: 30 }).beamDeg).toBe(60);
    expect(spot({ angle: 5 }).beamDeg).toBe(20); // clamped to the schema's 10 degree half angle
  });

  it('a physical optic widens the beam and only loses light; WASH is not a x2 lift', () => {
    const opal = spot({ beam: 36, optic: 'OPAL' });
    expect(opal.beamDeg).toBeCloseTo(36 * 1.25, 6);
    expect(opal.lumens).toBeCloseTo(1000 * 0.8, 9);
    expect(spot({ beam: 36, optic: 'SPREAD' }).beamDeg).toBeCloseTo(36 * 1.6, 6);
    const honey = spot({ beam: 36, optic: 'HONEYCOMB' });
    expect(honey.beamDeg).toBeCloseTo(36 * 0.9, 6);
    expect(honey.lumens).toBeCloseTo(700, 9);
    // OVAL aims at the floor point of the oval; WASH out of reach of a wall is a plain CLEAR spot.
    expect(spot({ optic: 'WASH' })).toMatchObject({ lumens: 1000, direction: [0, -1, 0] });
    expect(spot({ beam: 60, optic: 'OVAL' }).lumens).toBeCloseTo(850, 9);
  });

  it('WASH near a wall aims at the wall with its wash cone and is not boosted', () => {
    const light = one(inventory([placed('s', WIDE_SPOT, 3, 2.7, 0.4)], { fixtures: [fixture('s', { optic: 'WASH' })] }), 's');
    expect(light.direction[2]).toBeLessThan(-0.2);
    expect(light.beamDeg).toBeGreaterThanOrEqual(60);
    expect(light.lumens).toBeCloseTo(1000, 9);
  });

  it('a stored multiplier outside the schema range or a garbage colour never gives more than the range', () => {
    expect(spot({ intensity: 50 }).lumens).toBeCloseTo(3000, 9);
    expect(spot({ intensity: Number.NaN }).lumens).toBeCloseTo(1000, 9);
    expect(spot({ colorTemp: 90000 }).cctK).toBe(6500);
    expect(spot({ colorTemp: Number.NaN }).cctK).toBe(DEFAULT_LAMP_CCT_K);
  });
});

describe('renderLights: off states and switches', () => {
  const items = [placed('on', 'chandelier', 2, 2.7, 2), placed('off', 'pendant', 4, 2.7, 2), placed('none', 'none', 1, 0, 1), placed('spot', DEFAULT_SPOT_PRODUCT_ID, 3, 2.7, 3), placed('custom', 'spotPlain', 5, 2.7, 4)];

  it('an off fixture and a NONE product are not in the inventory', () => {
    const lights = inventory(items, { fixtures: [fixture('off', { on: false })], defaultSpotIds: ['spot'] });
    expect(ids(lights).sort()).toEqual(['custom', 'on', 'spot']);
  });

  it('the default-spots switch removes only default spots', () => {
    const lights = inventory(items, { defaultSpotIds: ['spot'], defaultSpotsOn: false });
    expect(ids(lights).sort()).toEqual(['custom', 'off', 'on']);
    // Without the id in defaultSpotIds the same product is an ordinary item and stays.
    expect(ids(inventory(items, { defaultSpotsOn: false }))).toContain('spot');
    expect(one(inventory(items, { defaultSpotIds: ['spot'] }), 'spot').defaultSpot).toBe(true);
  });

  it('a design with no lit fixture has an empty inventory', () => {
    expect(inventory([placed('o', 'pendant', 1, 2.7, 1)], { fixtures: [fixture('o', { on: false })] })).toEqual([]);
    expect(inventory([])).toEqual([]);
  });
});

describe('renderLights: captured lights and default spots', () => {
  const room = (...objects: CapturedObject[]): RoomDocument => ({ ...rectRoom(), capturedObjects: objects });
  const lamps = [
    capturedObject('ch', 'lighting.chandelier', 3, 1.9, 2.5, 0.7),
    capturedObject('sc', 'lighting.wall_sconce', 0.1, 1.5, 2, 0.3),
    capturedObject('fl', 'lighting.floor_lamp', 1, 0, 1, 1.5),
    capturedObject('hidden', 'lighting.pendant', 2, 1.9, 2, 0.5, { visible: false }),
    capturedObject('sofa', 'seating.sofa', 2, 0, 2),
  ];
  const run = (r: RoomDocument, lighting: Partial<SceneDocument['lighting']> = {}, items: PlacedItem[] = []) => renderLights({ room: r, scene: sceneOf(items, lighting), fixtures: kitFixtures });

  it('lists visible light objects as estimated captured lights with the live position', () => {
    const lights = run(room(...lamps));
    expect(ids(lights)).toEqual(['cap:ch', 'cap:sc', 'cap:fl']);
    expect(one(lights, 'cap:ch')).toMatchObject({ captured: true, estimated: true, kind: 'POINT', lumens: 2400, direction: [0, -1, 0] });
    expect(one(lights, 'cap:ch').position[1]).toBeCloseTo(1.9 - 0.06, 9); // the measured box bottom, not the top
    expect(one(lights, 'cap:fl').direction).toEqual([0, 1, 0]);
  });

  it('capturedLightsOn false and a per-object on false remove them; a user colour and brightness apply', () => {
    expect(run(room(...lamps), { capturedLightsOn: false })).toEqual([]);
    const some = run(room(...lamps), { fixtures: [fixture('cap:ch', { on: false }), fixture('cap:sc', { intensity: 2, colorTemp: 2700 })] });
    expect(ids(some)).toEqual(['cap:sc', 'cap:fl']);
    expect(one(some, 'cap:sc')).toMatchObject({ lumens: 800, cctK: 2700 });
  });

  it('keeps the beam guard (a ceiling light whose top reaches the ceiling is a beam) and the spot de-dupe', () => {
    const lights = run(room(capturedObject('beam', 'lighting.pendant', 2, 2.5, 2, 0.5), capturedObject('dup', 'lighting.spotlight', 3.1, 2.6, 3, 0.1), capturedObject('own', 'lighting.spotlight', 5, 2.6, 4, 0.1)), { defaultSpotIds: ['spot'] }, [placed('spot', DEFAULT_SPOT_PRODUCT_ID, 3, 2.7, 3)]);
    expect(ids(lights).sort()).toEqual(['cap:own', 'spot']);
    expect(one(lights, 'cap:own')).toMatchObject({ kind: 'SPOT', estimated: true, lumens: 500 });
  });

  it('is not capped by the live budget (the live view lights at most 6 and a few captured ones)', () => {
    const many = Array.from({ length: 12 }, (_, i) => capturedObject(`c${i}`, 'lighting.chandelier', 0.5 + (i % 6), 1.5, 0.5 + Math.floor(i / 6) * 2, 0.5));
    expect(run(room(...many))).toHaveLength(12);
    const live = resolveFixtureLights({ room: room(...many), scene: sceneOf(), fixtures: kitFixtures, budget: lightBudget('desktop') });
    expect(live.length).toBeLessThan(12);
  });
});

describe('renderLights: estimated flags', () => {
  it('is false only for a product with lumens in the product data', () => {
    const lights = inventory([placed('mapped', WIDE_SPOT, 1, 2.7, 1), placed('cyl', CYLINDER_SPOT, 2, 2.7, 1), placed('guess', 'spotPlain', 3, 2.7, 1), placed('lamp', 'chandelier', 4, 2.7, 1)]);
    expect(one(lights, 'mapped')).toMatchObject({ estimated: false, lumens: 1000 });
    expect(one(lights, 'cyl')).toMatchObject({ estimated: false, lumens: SPOT_LUMEN_BY_PRODUCT_ID[CYLINDER_SPOT] });
    expect(one(lights, 'guess')).toMatchObject({ estimated: true, lumens: 500 });
    expect(one(lights, 'lamp')).toMatchObject({ estimated: true });
  });

  it('a product id like "constructor" is not product data', () => {
    const fixtures = new Map(kitFixtures).set('constructor', { productId: 'constructor', fixtureType: 'SPOT', width: 0.1, depth: 0.1, height: 0.05, anchorType: 'CEILING' });
    const lights = renderLights({ room: rectRoom(), scene: sceneOf([placed('x', 'constructor', 1, 2.7, 1)]), fixtures });
    expect(lights[0]).toMatchObject({ estimated: true, lumens: 500 });
  });
});

describe('renderLights: never merged, never budgeted', () => {
  it('lists every spot of a crowded ceiling while the live view merges them into the slot budget', () => {
    const spots = Array.from({ length: 20 }, (_, i) => placed(`s${i}`, WIDE_SPOT, 0.5 + (i % 5) * 1.0, 2.7, 0.5 + Math.floor(i / 5) * 1.1));
    const scene = sceneOf(spots);
    const lights = renderLights({ room: rectRoom(), scene, fixtures: kitFixtures });
    expect(lights).toHaveLength(20);
    const live = resolveFixtureLights({ room: rectRoom(), scene, fixtures: kitFixtures, budget: lightBudget('desktop') });
    expect(live.length).toBeLessThanOrEqual(6);
    expect(live.some((l) => l.members)).toBe(true);
    // No live fudge: every one is 1000 lm / 100 degrees, the sum is the sum.
    expect(lights.reduce((sum, l) => sum + l.lumens, 0)).toBeCloseTo(20000, 6);
  });
});

describe('renderLights: drift against the live view', () => {
  it('every id lit in the live output is in the inventory, and an off fixture is in neither', () => {
    let checked = 0;
    for (let seed = 1; seed <= 150; seed += 1) {
      const { room, scene } = randomScene(seed);
      const inv = new Set(ids(renderLights({ room, scene, fixtures: kitFixtures })));
      for (const tier of ['desktop', 'touch'] as const) {
        const live = resolveFixtureLights({ room, scene, fixtures: kitFixtures, budget: lightBudget(tier), cookieOptics: true });
        for (const id of litIdsOf(live)) {
          expect(inv.has(id)).toBe(true);
          checked += 1;
        }
      }
      const off = new Set(scene.lighting.fixtures?.filter((f) => !f.on).map((f) => f.itemId));
      for (const id of off) expect(inv.has(id)).toBe(false);
      // ... and in neither: an off fixture is not lit in the live output either (merged members included).
      for (const tier of ['desktop', 'touch'] as const)
        for (const id of litIdsOf(resolveFixtureLights({ room, scene, fixtures: kitFixtures, budget: lightBudget(tier), cookieOptics: true }))) expect(off.has(id)).toBe(false);
      if (scene.lighting.capturedLightsOn === false) for (const id of inv) expect(id.startsWith('cap:')).toBe(false);
      // Stage 1 is what both read: the inventory is exactly the drafts.
      expect([...inv].sort()).toEqual(fixtureDrafts({ room, scene, fixtures: kitFixtures }).map((d) => d.itemId).sort());
    }
    expect(checked).toBeGreaterThan(300);
  });
});

describe('renderLights: garbage in, no throw', () => {
  it('survives stored garbage and returns only finite numbers', () => {
    const items = [
      placed('nan', 'spotPlain', Number.NaN, 2.7, 1),
      placed('rot', 'panel', 1, 2.7, 1, { rotationY: Number.NaN }),
      placed('wall', 'sconce', 1, 1, 1, { wallIndex: 99 }),
      placed('missing', 'no-such-product', 1, 1, 1),
      placed('inf', 'linearLong', 2, 2.7, 2, { rotationY: Number.POSITIVE_INFINITY }),
    ];
    const fixtures = new Map(kitFixtures).set('nanDims', { productId: 'nanDims', fixtureType: 'LINEAR', width: Number.NaN, depth: -3, height: Number.POSITIVE_INFINITY, anchorType: 'CEILING' });
    const lights = renderLights({
      room: { ...lRoom(), capturedObjects: [capturedObject('g', 'lighting.pendant', Number.NaN, 1, 1)] },
      scene: sceneOf([...items, placed('nd', 'nanDims', 1, 2.7, 1)], { fixtures: [fixture('rot', { intensity: Number.NaN, colorTemp: Number.NaN, beam: Number.NaN })] }),
      fixtures,
    });
    expect(lights.length).toBeGreaterThan(0);
    for (const l of lights) {
      for (const v of [...l.position, ...l.direction, ...l.axis, l.lumens, l.cctK, l.size.width, l.size.height]) expect(Number.isFinite(v)).toBe(true);
      expect(Math.hypot(...l.direction)).toBeCloseTo(1, 6);
      expect(Number.isFinite(renderEmission(l).colour[0])).toBe(true);
    }
    expect(ids(lights)).not.toContain('nan');
  });
});

describe('renderLighting', () => {
  it('returns the lights and the daylight together', () => {
    const result = renderLighting({ room: rectRoom(), scene: sceneOf([placed('p', 'pendant', 3, 2.7, 2)]), fixtures: kitFixtures });
    expect(ids(result.lights)).toEqual(['p']);
    expect(result.daylight.on).toBe(true);
    expect(linearLuminance(kelvinToLinearRgb(result.lights[0]!.cctK))).toBeCloseTo(1, 9);
  });
});

describe('renderLighting: golden inventory (lights and daylight)', () => {
  const reference = () => {
    const room: RoomDocument = {
      ...lRoom(),
      capturedObjects: [capturedObject('ch', 'lighting.chandelier', 1.5, 1.9, 4, 0.7), capturedObject('fl', 'lighting.floor_lamp', 5, 0, 1, 1.5)],
      openings: [
        { id: 'win', wallIndex: 0, type: 'WINDOW', width: 1.6, height: 1.4, sillHeight: 0.9, offset: 1, swing: 'NONE' },
        { id: 'door', wallIndex: 1, type: 'DOOR', width: 0.9, height: 2.1, sillHeight: 0, offset: 0.8, swing: 'INWARD_LEFT' },
        { id: 'back', wallIndex: 4, type: 'WINDOW', width: 1.2, height: 1.2, sillHeight: 1, offset: 0.5, swing: 'NONE' },
      ],
    };
    const items = [
      placed('c1', 'chandelier', 3, 2.7, 1.5),
      placed('p1', 'pendant', 1.5, 2.7, 1.5),
      placed('s1', WIDE_SPOT, 4.5, 2.7, 1),
      placed('s2', CYLINDER_SPOT, 5, 2.7, 2),
      placed('s3', 'spotPlain', 1, 2.7, 3.5, { rotationY: 0.7 }),
      placed('s4', WIDE_SPOT, 5.5, 2.7, 0.4),
      placed('f1', 'floor', 0.5, 0, 4.5),
      placed('t1', 'table', 2, 0.75, 0.5),
      placed('w1', 'sconce', 2, 1.6, 0),
      placed('pa1', 'panel', 4, 2.7, 2.5, { rotationY: 0.3 }),
      placed('pw1', 'panelWall', 3.5, 1.2, 0),
      placed('l1', 'linearLong', 2, 2.7, 4),
      placed('l2', 'linearWall', 5.5, 0.5, 0, { wallIndex: 0 }),
      placed('st1', 'strip', 4.5, 2.7, 0.2),
      placed('off', 'pendant', 3, 2.7, 3),
      // A curtain (not a fixture product) on a rail over the window.
      placed('cur', 'drape', 1.8, 0, 0.22, { anchor: 'WALL', wallIndex: 0 }),
    ];
    const scene = sceneOf(
      items,
      {
        exterior: { azimuth: 200, elevation: 35, intensity: 1.3, colorTemp: 5200 },
        fixtures: [fixture('s1', { beam: 36, optic: 'OPAL', colorTemp: 2700 }), fixture('s4', { optic: 'WASH' }), fixture('c1', { intensity: 1.5 }), fixture('t1', { colorTemp: 2200, intensity: 0.4 }), fixture('off', { on: false }), fixture('cap:fl', { intensity: 2 })],
      },
      {
        curtainRails: [{ id: 'r1', wallIndex: 0, offset: 0.7, length: 2.2, height: 2.4 }],
        openings: [{ openingId: 'door', style: 'GLAZED' }],
        designZones: [{ id: 'sky1', kind: 'CEILING_OPENING', x: 3, z: 1.5, width: 1, depth: 0.8, rotationY: 0.3, wellDepth: 0.2, host: 'ROOF' }] as never,
      },
    );
    const webFacts: RenderWebFacts = { curtains: new Map([['cur', 1.2]]), curtainRoles: new Map([['cur', 'DRAPE' as const]]), ceilingExposure: 'TOP' };
    return { room, scene, webFacts };
  };

  it('matches the stored inventory of the reference scene (regenerate on purpose with LV8I_UPDATE_GOLDEN=1 and review the diff)', () => {
    const { room, scene, webFacts } = reference();
    const result = renderLighting({ room, scene, fixtures: kitFixtures, webFacts });
    const rounded = JSON.parse(JSON.stringify(result, (_, v) => (typeof v === 'number' ? Math.round(v * 1e6) / 1e6 + 0 : v)));
    if (process.env.LV8I_UPDATE_GOLDEN === '1') writeFileSync(GOLDEN, `${JSON.stringify(rounded, null, 1)}\n`);
    expect(rounded).toEqual(JSON.parse(readFileSync(GOLDEN, 'utf8')));
    expect(rounded.lights).toHaveLength(16);
    // The curtain halves nothing it does not cover: the window is dimmed by the legacy factor, the glazed door and the skylight are in, the back window is in.
    expect(result.daylight.openings.map((o) => [o.id, o.transmission])).toEqual([['win', WINDOW_FILL_CURTAIN_FACTOR], ['door', 1], ['back', 1], ['sky1', 1]]);
  });
});
