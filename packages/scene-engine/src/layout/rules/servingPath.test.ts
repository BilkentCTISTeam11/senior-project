import { describe, expect, it } from 'vitest';
import type { Vec2 } from '@keyif/scene-schema';
import { evaluateRules } from './evaluate';
import { ruleModes } from './modes';
import { SERVING_NO_ROUTE_COST, servicePointsOf, servingPathRule } from './servingPath';
import { ctxOf, diningSet, door, item, type KitOptions } from './servingTestKit';

// Room 3.6 x 4.2, kitchen door centred on the short wall z = 0, so the door source is (1.8, 0.3).
const DOOR_SOURCE = { kind: 'kitchenDoor' as const, point: [1.8, 0.3] as Vec2, openingId: 'k' };
const open = (over: KitOptions = {}): KitOptions => ({ openings: [door('k', 0, 1.35)], context: { roomType: 'DINING', openings: [], servingSources: [DOOR_SOURCE] }, ...over });
const modes = { 'dining.servingPath': 'shadow' } as const;
const measure = (items: ReturnType<typeof diningSet>, opts: KitOptions = open()) => servingPathRule.measure(ctxOf(items, opts))!;

describe('dining.servingPath: spec', () => {
  it('has the documented identity', () => {
    expect(servingPathRule).toMatchObject({ id: 'dining.servingPath', rooms: ['DINING', 'LIVING', 'KITCHEN'], needs: ['diningTable', 'servingSource'], weight: 1, defaultMode: 'active', source: 'AI-31 s5; AI-27 3.8' });
  });
  it('is active by default (D1) but the global shadow flag caps it and off turns it off', () => {
    expect(ruleModes({ AI_DESIGN_RULES: 'active' })['dining.servingPath']).toBe('active');
    expect(ruleModes({ AI_DESIGN_RULES: 'shadow' })['dining.servingPath']).toBe('shadow');
    expect(ruleModes({ AI_DESIGN_RULES: 'off' })['dining.servingPath']).toBe('off');
  });
});

describe('dining.servingPath: measures', () => {
  it('open door-to-table distance is within 10% of the straight-line distance minus the 0.45 m service band', () => {
    const m = measure(diningSet(1.8, 3.0));
    // Door source (1.8, 0.3) to the table's near end edge (1.8, 2.2): 1.9 m; the service cell stands up to 0.45 m short of the edge.
    const analytic = 1.9 - 0.45;
    expect(m.servingReachable).toBe(1);
    expect(Math.abs(m.servingDistanceM - analytic) / analytic).toBeLessThanOrEqual(0.1);
    expect(m.servingCrossings).toBe(0);
    expect(m.servingWidthM).toBe(0.9);
    expect(m.sourceCount).toBe(1);
  });

  it('the cost is free up to 1.5 m, then 2 points per metre (cap 6)', () => {
    const near = measure(diningSet(1.8, 3.0)), far = measure(diningSet(1.8, 3.6, 2));
    expect(servingPathRule.cost(near)).toBe(0);
    expect(servingPathRule.cost(far)).toBeCloseTo(Math.max(0, far.servingDistanceM - 1.5) * 2, 9);
    expect(servingPathRule.cost(far)).toBeGreaterThan(0);
    expect(servingPathRule.cost({ ...far, servingDistanceM: 20 })).toBe(6);
  });

  it('a sofa between the door and the table makes the route longer (the table serves from its far end)', () => {
    const clear = measure(diningSet(1.8, 3.2));
    const m = measure([...diningSet(1.8, 3.2), item('sofa', 'sofa', 1.8, 1.2, 0)]);
    expect(m.servingReachable).toBe(1);
    expect(m.servingDistanceM).toBeGreaterThan(clear.servingDistanceM + 1);
    expect(servingPathRule.cost(m)).toBeGreaterThan(servingPathRule.cost(clear));
  });

  it('a sofa front on the only service side is a crossing and costs 1.5', () => {
    // The table's far end touches the wall, so dishes go down at the near end; the sofa's front strip covers every cell a server can stand on there.
    const table = diningSet(1.8, 3.4), clear = measure(table);
    const m = measure([...table, item('sofa', 'sofa', 1.8, 1.55, 0)]);
    expect(clear.servingCrossings).toBe(0);
    expect(m.servingCrossings).toBe(1);
    expect(servingPathRule.cost(m)).toBeCloseTo(servingPathRule.cost({ ...m, servingCrossings: 0 }) + 1.5, 9);
  });

  it('the TV viewing zone counts as 2 crossings', () => {
    // TV unit on the west wall looks at a sofa on the east wall; the table's near end stands inside the 1.4 m wide viewing zone.
    const table = diningSet(1.8, 3.4);
    const living = [item('unit', 'unit', 0.21, 2.0, Math.PI / 2), item('sofa', 'sofa', 3.1, 2.0, -Math.PI / 2)];
    const m = measure([...table, ...living]);
    expect(m.servingReachable).toBe(1);
    expect(m.servingCrossings).toBe(2);
    expect(servingPathRule.cost(m)).toBeCloseTo(Math.min(6, Math.max(0, m.servingDistanceM - 1.5) * 2) + 3, 9);
  });

  it('a kitchen run in the room is a source and brings the table closer than the door', () => {
    const run = [item('c1', 'cab', 0.3, 3.9, Math.PI), item('c2', 'cab', 0.9, 3.9, Math.PI)];
    const items = [...diningSet(1.8, 1.9), ...run];
    const m = measure(items, open({ context: { roomType: 'DINING', openings: [], servingSources: [] } }));
    expect(m.sourceCount).toBe(1);
    expect(m.servingReachable).toBe(1);
    expect(measure(items).sourceCount).toBe(2);
  });

  it('a table ringed by chairs is served from behind them: a finite distance, cost 0 when near, the fallback flagged', () => {
    for (const set of [diningSet(1.8, 3.0, 2, 2), diningSet(1.8, 3.0, 3, 2)]) {
      expect(servicePointsOf(ctxOf(set, open()), set[0]!)).toEqual([]);
      const m = measure(set);
      expect(m.servingPointsFallback).toBe(1);
      expect(m.servingReachable).toBe(1);
      expect(m.servingDistanceM).toBeGreaterThan(0);
      expect(m.servingDistanceM).toBeLessThan(1.5);
      expect(servingPathRule.cost(m)).toBe(0);
    }
    expect(measure(diningSet(1.8, 3.0)).servingPointsFallback).toBe(0);
  });

  it('a ringed table walled in by furniture still gets no route and cost 9', () => {
    // A row of cabinets across the room (not against a wall, so not a kitchen run) seals the door from the table.
    const wall = [0.3, 0.9, 1.5, 2.1, 2.7, 3.3].map((x, i) => item(`w${i}`, 'cab', x, 1.0, 0));
    const m = measure([...diningSet(1.8, 3.0, 3, 2), ...wall]);
    expect(m).toMatchObject({ servingReachable: 0, servingDistanceM: -1, servingPointsFallback: 1 });
    expect(servingPathRule.cost(m)).toBe(SERVING_NO_ROUTE_COST);
  });

  it('two tables are cached apart: service points follow the table asked about', () => {
    const items = [...diningSet(1.8, 3.0), item('table2', 'table', 0.9, 1.2, 0)];
    const ctx = ctxOf(items, open());
    const first = servicePointsOf(ctx, items[0]!), second = servicePointsOf(ctx, items[items.length - 1]!);
    expect(second).not.toEqual(first);
    expect(servicePointsOf(ctx, items[0]!)).toBe(first);
  });

  it('a chairless long side is a service side; stretches shorter than 0.6 m beside a chair are not', () => {
    const ringed = diningSet(1.8, 3.0, 2, 2);
    expect(servicePointsOf(ctxOf(ringed, open()), ringed[0]!)).toEqual([]);
    // Take the two chairs of one long side away: that whole side (1.6 m) takes dishes.
    const side = ringed.filter((i) => i.id !== 'chair0' && i.id !== 'chair1');
    const points = servicePointsOf(ctxOf(side, open()), side[0]!);
    expect(points.length).toBeGreaterThan(0);
    expect(points.every((p) => Math.abs(p[0] - (1.8 - 0.45)) < 1e-9)).toBe(true);
    // A lone chair per long side leaves 0.575 m either side of it: below the 0.6 m minimum.
    const lone = diningSet(1.8, 3.0, 1, 2);
    expect(servicePointsOf(ctxOf(lone, open()), lone[0]!)).toEqual([]);
  });

  it('a table walled in by the room has no route either', () => {
    // Table 0.2 m from every wall in a small room: nothing 0.6 m wide fits round it.
    const tight = { ...open(), polygon: [[0, 0], [2.2, 0], [2.2, 2.2], [0, 2.2]] as Vec2[], openings: [door('k', 0, 0.65)] };
    const m = measure([item('table', 'table', 1.1, 0.9, 0)], { ...tight, context: { openings: [], servingSources: [{ kind: 'kitchenDoor', point: [1.1, 0.3] }] } });
    expect(m.servingReachable).toBe(0);
  });

  it('is deterministic: two evaluations of equal inputs are equal', () => {
    const items = [...diningSet(1.2, 2.8), item('sofa', 'sofa', 2.5, 1.2, 0)];
    expect(measure(items)).toEqual(measure(items));
    expect(measure(items)).toEqual(measure([...items].reverse()));
  });
});

describe('dining.servingPath: through evaluateRules', () => {
  it('without any serving source the rule is skipped and names it', () => {
    const [r] = evaluateRules(ctxOf(diningSet(1.8, 3.0), { context: { roomType: 'DINING', openings: [], servingSources: [] } }), modes, [servingPathRule]);
    expect(r).toMatchObject({ id: 'dining.servingPath', status: 'skipped', missing: ['servingSource'] });
  });

  it('without a table the rule is skipped and names the table', () => {
    const [r] = evaluateRules(ctxOf([], open()), modes, [servingPathRule]);
    expect(r).toMatchObject({ status: 'skipped', missing: ['diningTable'] });
  });

  it('reports pass with metrics and an English explanation', () => {
    const [r] = evaluateRules(ctxOf(diningSet(1.8, 3.0), open()), modes, [servingPathRule]);
    expect(r).toMatchObject({ status: 'pass', cost: 0 });
    expect(r!.metrics).toHaveProperty('servingDistanceM');
    expect(r!.explain).toMatch(/walking distance/);
  });

  it('explains in Turkish, with and without crossings, and when there is no route', () => {
    const base = { servingDistanceM: 2.34, servingWidthM: 0.8, servingCrossings: 0, sourceCount: 1, servingReachable: 1, servingPointsFallback: 0 };
    expect(servingPathRule.explain!(base, 'tr')).toBe('Masa mutfağa 2.3 m yürüme mesafesinde; servis yolu başka bir oturma alanından geçmiyor.');
    expect(servingPathRule.explain!({ ...base, servingCrossings: 2 }, 'tr')).toBe('Masa mutfağa 2.3 m yürüme mesafesinde; servis yolu 2 alandan geçiyor.');
    expect(servingPathRule.explain!({ ...base, servingReachable: 0 }, 'en')).toMatch(/No reachable serving route/);
    expect(servingPathRule.explain!({ ...base, servingPointsFallback: 1 }, 'en')).toMatch(/walking distance.*from behind them/);
    expect(servingPathRule.explain!({ ...base, servingPointsFallback: 1 }, 'tr')).toMatch(/sandalyelerin arkasından/);
  });
});
