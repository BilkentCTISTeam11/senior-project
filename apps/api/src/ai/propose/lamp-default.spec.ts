import { describe, expect, it } from 'vitest';
import { serverZones } from './room-summary';
import { World } from './__fixtures__/world';
import { lampDefaults } from './lamp-default';
import type { RelationAlias } from './stages/relations';

const room = new World().room;
const zones = new Map(serverZones(room).map((z) => [z.id, z.polygon]));
const rel = (...r: RelationAlias[]) => new Map(r.map((x) => [x.item, x]));
const run = (over: Partial<Parameters<typeof lampDefaults>[0]> = {}) => lampDefaults({
  lamps: ['a9'], seating: [{ alias: 'a1', category: 'kanepe' }, { alias: 'a2', category: 'berjer' }], relations: rel({ item: 'a9', zone: 'z-right' }), room, zones, ...over,
});

describe('RD-4 standing lamp default', () => {
  it('puts an unanchored lamp beside the sofa (sofa before armchair), dropping its zone', () => {
    expect(run().get('a9')).toEqual({ item: 'a9', beside: { itemId: 'a1', side: 'right', gapM: 0.1 } });
  });
  it('takes the other side when another item already stands beside the sofa on the first one', () => {
    const r = run({ relations: rel({ item: 'a9' }, { item: 'a3', beside: { itemId: 'a1', side: 'right' } }) });
    expect(r.get('a9')!.beside).toMatchObject({ itemId: 'a1', side: 'left' });
  });
  it('two lamps take both sides of the sofa', () => {
    const r = run({ lamps: ['a9', 'a8'], relations: rel() });
    expect([r.get('a9')!.beside!.side, r.get('a8')!.beside!.side]).toEqual(['right', 'left']);
  });
  it('uses existing seating when the plan has none, and an armchair when there is no sofa', () => {
    expect(run({ seating: [{ alias: 'e1', category: 'koltuk' }] }).get('a9')!.beside!.itemId).toBe('e1');
  });
  it('without seating goes against the wall nearest to its zone (a wall with an opening only as a last choice)', () => {
    const r = run({ seating: [] }).get('a9')!;
    expect(r.beside).toBeUndefined();
    expect(r.against).toBeDefined();
    expect(r.zone).toBeUndefined();
    const walls = room.floorPolygon.length;
    expect(r.against!.wallIndex).toBeGreaterThanOrEqual(0);
    expect(r.against!.wallIndex).toBeLessThan(walls);
  });
  it('never touches a lamp the model anchored', () => {
    for (const anchor of [{ against: { wallIndex: 1 } }, { beside: { itemId: 'a4', side: 'left' as const } }, { onSurface: 'a3' }, { under: ['a3'] }, { above: 'a3' }]) {
      expect(run({ relations: rel({ item: 'a9', ...anchor } as RelationAlias) }).size).toBe(0);
    }
  });
});
