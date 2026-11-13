import { describe, expect, it } from 'vitest';
import { type ResolvedFixtureLight } from '@keyif/scene-engine';
import { planCookieElements, planShadows } from './cookiePlan';

const light = (slot: number, extra: Partial<ResolvedFixtureLight> = {}): ResolvedFixtureLight => ({
  itemId: `i${slot}`,
  slot,
  fixtureType: 'SPOT',
  position: [slot, 2.6, 1],
  color: '#fff',
  intensity: 5,
  distance: 6,
  decay: 2,
  castShadow: slot < 2,
  angle: 0.8,
  target: [slot, 0, 1],
  ...extra,
});
const oval = (slot: number) => light(slot, { cookie: 'oval' });
const wash = (slot: number) =>
  light(slot, { cookie: 'wash', cookieWash: { distance: 0.5, height: 2.6, halfAngle: 0.78 } });
const six = (overrides: Record<number, ResolvedFixtureLight> = {}) =>
  Array.from({ length: 6 }, (_, i) => overrides[i] ?? light(i));

describe('planCookieElements (CV2-20 20b)', () => {
  it('K = 0: no map anywhere and the lights as resolved', () => {
    const plan = planCookieElements(six(), 0);
    expect(plan.maps.every((m) => m === undefined)).toBe(true);
    expect(plan.lights.map((l) => l?.itemId)).toEqual(['i0', 'i1', 'i2', 'i3', 'i4', 'i5']);
  });

  it('armed with no cookie light: the LAST K elements carry a padded map and the lights stay where they are (identity)', () => {
    const plan = planCookieElements(six(), 3);
    expect(plan.maps.map((m) => m?.kind)).toEqual([
      undefined,
      undefined,
      undefined,
      'pad',
      'pad',
      'pad',
    ]);
    expect(plan.lights.map((l) => l?.itemId)).toEqual(['i0', 'i1', 'i2', 'i3', 'i4', 'i5']);
    expect(plan.lights.map((l) => l?.slot)).toEqual([0, 1, 2, 3, 4, 5]);
    expect(planCookieElements(six(), 2).maps.map((m) => m?.kind)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      'pad',
      'pad',
    ]);
  });

  it('the number of mapped elements and their indices never depend on which lights wear cookies (so picking an optic never recompiles)', () => {
    const shape = (plan: ReturnType<typeof planCookieElements>) =>
      plan.maps.map((m) => m !== undefined);
    const idle = shape(planCookieElements(six(), 3));
    for (const overrides of [
      { 0: oval(0) },
      { 2: wash(2) },
      { 1: oval(1), 4: wash(4) },
      { 0: oval(0), 1: oval(1), 2: wash(2) },
      { 5: oval(5) },
    ] as Record<number, ResolvedFixtureLight>[])
      expect(shape(planCookieElements(six(overrides), 3))).toEqual(idle);
  });

  it('a cookie light moves onto a map element by swapping with the light that stood there; its slot follows', () => {
    const plan = planCookieElements(six({ 0: oval(0) }), 3);
    expect(plan.lights[5]!.itemId).toBe('i0');
    expect(plan.lights[5]!.slot).toBe(5);
    expect(plan.lights[0]!.itemId).toBe('i5');
    expect(plan.lights[0]!.slot).toBe(0);
    expect(plan.maps[5]).toEqual({ kind: 'oval' });
    expect(plan.maps[3]).toEqual({ kind: 'pad' });
    expect(plan.lights.map((l) => l!.itemId).sort()).toEqual(['i0', 'i1', 'i2', 'i3', 'i4', 'i5']);
  });

  it('a cookie light already on a map element stays; a wash carries its texture inputs', () => {
    const plan = planCookieElements(six({ 4: wash(4) }), 3);
    expect(plan.lights[4]!.itemId).toBe('i4');
    expect(plan.maps[4]).toEqual({ kind: 'wash', distance: 0.5, height: 2.6, halfAngle: 0.78 });
    expect(plan.lights.map((l) => l!.itemId)).toEqual(['i0', 'i1', 'i2', 'i3', 'i4', 'i5']);
  });

  it('several cookie lights each get a distinct map element; those beyond K degrade to a plain cone', () => {
    const plan = planCookieElements(six({ 0: oval(0), 1: wash(1), 2: oval(2) }), 2);
    expect(plan.maps.map((m) => m?.kind)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      'wash',
      'oval',
    ]);
    // Cookie lights fill the map elements from the last one backwards, in slot order.
    expect(plan.lights[5]!.itemId).toBe('i0');
    expect(plan.lights[4]!.itemId).toBe('i1');
    // The third cookie light (slot 2) lost out: no cookie field, still a cone aimed as resolved.
    const third = plan.lights.find((l) => l?.itemId === 'i2')!;
    expect(third.cookie).toBeUndefined();
    expect(third.cookieWash).toBeUndefined();
    expect(third.angle).toBe(0.8);
  });

  it('with no maps at all (K = 0, or a link failure) every cookie light is a plain cone', () => {
    const plan = planCookieElements(six({ 1: wash(1) }), 0);
    expect(plan.lights[1]!.cookie).toBeUndefined();
    expect(plan.lights[1]!.penumbra).toBe(0.5); // the aimed cone's soft edge (spec 14.3), not the cookie's near-hard one
    expect(plan.maps.every((m) => m === undefined)).toBe(true);
  });

  it('empty elements are parked and may hold a padded map; a swap target can be an empty element', () => {
    const plan = planCookieElements([oval(0)], 2);
    expect(plan.maps.map((m) => m?.kind)).toEqual([
      undefined,
      undefined,
      undefined,
      undefined,
      'pad',
      'oval',
    ]);
    expect(plan.lights[5]!.itemId).toBe('i0');
    expect(plan.lights[4]).toBeUndefined();
    expect(plan.lights[0]).toBeUndefined();
  });

  it('never exceeds the elements there are', () => {
    expect(planCookieElements(six(), 99).maps.every((m) => m?.kind === 'pad')).toBe(true);
    expect(planCookieElements(six(), -1).maps.every((m) => m === undefined)).toBe(true);
  });
});

describe('planShadows (CV2-20 20b review B1)', () => {
  const lightAt = (slot: number, extra: Partial<ResolvedFixtureLight> = {}) => light(slot, extra);
  const point = (slot: number) =>
    light(slot, { fixtureType: 'CHANDELIER', angle: undefined, target: undefined });
  const options = (extra = {}) => ({
    cookieSlots: 3,
    areaLights: false,
    interiorShadows: 2,
    ...extra,
  });

  it('without cookies it is the legacy assignment: the first interiorShadows elements, as spot or point by the light there', () => {
    const resolved = [point(0), lightAt(1), lightAt(2)];
    const flags = planShadows(resolved, options({ cookieSlots: 0 }));
    expect(flags.spot).toEqual([false, true, false, false, false, false]);
    expect(flags.point).toEqual([true, false, false, false, false, false]);
  });

  it('an empty element in the caster range casts as a point light (as the parked pointLight always did)', () => {
    const flags = planShadows([lightAt(0)], options({ cookieSlots: 0 }));
    expect(flags.spot).toEqual([true, false, false, false, false, false]);
    expect(flags.point).toEqual([false, true, false, false, false, false]);
  });

  it('does not depend on which light wears a cookie: the identity lights decide', () => {
    const plain = [lightAt(0), lightAt(1), lightAt(2), lightAt(3)];
    const wearing = [oval(0), lightAt(1), lightAt(2), wash(3)];
    expect(planShadows(wearing, options())).toEqual(planShadows(plain, options()));
  });

  it('never casts on a map element', () => {
    const flags = planShadows(six(), options({ interiorShadows: 6 }));
    expect([...flags.spot, ...flags.point].filter(Boolean)).toHaveLength(3); // only elements 0..2 are not maps (K = 3)
    expect(flags.spot.slice(3)).toEqual([false, false, false]);
    expect(flags.point.slice(3)).toEqual([false, false, false]);
  });

  it('area mode: the first interiorShadows REAL lights cast, skipping area lights and map elements', () => {
    const panel = (slot: number) =>
      light(slot, { area: { width: 1, height: 1, rotationY: 0, facing: 'down' } });
    const resolved = [panel(0), panel(1), lightAt(2), lightAt(3), lightAt(4), lightAt(5)];
    const flags = planShadows(resolved, options({ areaLights: true, cookieSlots: 3 }));
    // Elements 3..5 carry maps, so only element 2 can cast (the second real light would sit on a map element).
    expect(flags.spot).toEqual([false, false, true, false, false, false]);
    expect(flags.point).toEqual([false, false, false, false, false, false]);
    const wide = planShadows(resolved, options({ areaLights: true, cookieSlots: 0 }));
    expect(wide.spot).toEqual([false, false, true, true, false, false]);
  });
});

describe('plain cone fallback (review L1)', () => {
  it('an oval beyond the maps loses the near-hard edge: the ordinary penumbra (no penumbra field), keeping everything else', () => {
    const o = light(0, { cookie: 'oval', penumbra: 0.05 });
    const plan = planCookieElements([o], 0);
    expect(plan.lights[0]!.cookie).toBeUndefined();
    expect('penumbra' in plan.lights[0]!).toBe(false);
    expect(plan.lights[0]!.angle).toBe(0.8);
  });

  it('lights that wear no cookie keep their own penumbra (a honeycomb edge stays)', () => {
    const honey = light(0, { penumbra: 0.06 });
    expect(planCookieElements([honey], 0).lights[0]!.penumbra).toBe(0.06);
    expect(planCookieElements([honey], 3).lights[0]!.penumbra).toBe(0.06);
  });
});

describe('merge with M9-1c2-c captured lights', () => {
  const captured = (slot: number) => light(slot, { itemId: `cap:o${slot}`, captured: true, castShadow: false });
  it('looks a slot up by its `slot` field (the resolved list may skip slots before the captured lights)', () => {
    // One item light at slot 0, captured lights from slot max(1, interiorShadows = 4).
    const resolved = [light(0), captured(4), captured(5)];
    const plan = planCookieElements(resolved, 0);
    expect(plan.lights.map((l) => l?.itemId)).toEqual(['i0', undefined, undefined, undefined, 'cap:o4', 'cap:o5']);
  });
  it('never swaps a captured light down onto a shadow element; a cookie light without a free map element degrades', () => {
    const resolved = [oval(0), captured(4), captured(5)];
    const plan = planCookieElements(resolved, 2);
    expect(plan.lights.map((l) => l?.itemId)).toEqual(['i0', undefined, undefined, undefined, 'cap:o4', 'cap:o5']);
    expect(plan.lights[0]?.cookie).toBeUndefined();
    expect(plan.maps.map((m) => m?.kind)).toEqual([undefined, undefined, undefined, undefined, 'pad', 'pad']);
  });
  it('a captured light never casts in the area-light mode', () => {
    const shadows = planShadows([light(0, { area: { width: 1, height: 1, rotationY: 0, facing: 'down' } as never }), captured(1)], { cookieSlots: 0, areaLights: true, interiorShadows: 2 });
    expect(shadows.spot.some(Boolean) || shadows.point.some(Boolean)).toBe(false);
  });
});
