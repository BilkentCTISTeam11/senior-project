import { describe, expect, it } from 'vitest';
import { type ResolvedFixtureLight } from '@keyif/scene-engine';
import { planCookieElements } from './cookiePlan';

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
    ])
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
