import { describe, expect, it } from 'vitest';
import { World } from './__fixtures__/world';
import { forgottenDefaults, lampDefaults } from './lamp-default';
import { dropUnavailableSlots } from './room-core';
import { a5MinUsableShare, a5MinUsableShareTolerant, relationsParserTolerant, type RelationAlias, type TolerantSets } from './stages/relations';
import type { Brief } from './stages/brief';
import { selectionParser, selectionParserTolerant } from './stages/selection';

const room = new World().room;
const slot = (category: string, over: Record<string, unknown> = {}) => ({ category, surfaceTarget: 'NONE', count: 1, priority: 3, mustHave: false, named: false, colours: [] as string[], ...over });
const brief = (slots: ReturnType<typeof slot>[]) => ({ onTopic: true, roomType: 'LIVING', slots } as unknown as Brief);

describe('RD-4 unavailable brief slots', () => {
  it('drops unnamed slots of categories without a live product and keeps named ones', () => {
    const b = brief([slot('kanepe'), slot('perde'), slot('yan-sehpa', { named: true }), slot('boya', { surfaceTarget: 'WALL' })]);
    const r = dropUnavailableSlots(b, ['kanepe', 'boya']);
    expect(r.brief.slots.map((s) => s.category)).toEqual(['kanepe', 'yan-sehpa', 'boya']);
    expect(r.dropped).toBe(1);
  });
  it('is a no-op when the live set is unknown, nothing is missing, or every slot would go', () => {
    const b = brief([slot('perde')]);
    expect(dropUnavailableSlots(b, undefined).brief).toBe(b);
    expect(dropUnavailableSlots(b, []).brief).toBe(b);
    expect(dropUnavailableSlots(b, ['kanepe']).brief).toBe(b);
    const ok = brief([slot('kanepe')]);
    expect(dropUnavailableSlots(ok, ['kanepe']).brief).toBe(ok);
  });
});

describe('RD-4 tolerant selection', () => {
  const aliases = new Map([['s1', [0, 0, 0]], ['s2', [2]], ['s3', [0]], ['s4', [0, 0]]]);
  const pick = (slotId: string, choice = 'c1') => ({ slotId, choice, variant: 'base', reason: 'OTHER', note: '' });
  it('the strict parser still rejects an omitted slot', () => {
    expect(() => selectionParser(aliases)({ picks: [pick('s1'), pick('s2'), pick('s3')] })).toThrow('slot set mismatch');
  });
  it('fills an omitted slot with the middle candidate when at least 70 % answered', () => {
    const out = selectionParserTolerant(aliases)({ picks: [pick('s1', 'c2'), pick('s2'), pick('s4')] });
    expect(out.filled).toEqual(['s3']);
    expect(out.picks.map((p) => [p.slotId, p.choice])).toEqual([['s1', 'c2'], ['s2', 'c1'], ['s3', 'c1'], ['s4', 'c1']]);
    const mid = selectionParserTolerant(aliases)({ picks: [pick('s2'), pick('s3'), pick('s4')] });
    expect(mid.picks.find((p) => p.slotId === 's1')).toMatchObject({ choice: 'c2', variant: 'base' });
  });
  it('ignores unknown and duplicate slots and treats an out-of-list alias as omitted', () => {
    const out = selectionParserTolerant(aliases)({ picks: [pick('s1'), pick('s1', 'c3'), pick('s2'), pick('s3'), pick('s9'), pick('s4', 'c7')] });
    expect(out.filled).toEqual(['s4']);
    expect(out.picks.find((p) => p.slotId === 's1')!.choice).toBe('c1');
  });
  it('still fails below 70 %', () => {
    expect(() => selectionParserTolerant(aliases)({ picks: [pick('s1'), pick('s2')] })).toThrow('slot set mismatch');
  });
});

describe('RD-4 forgotten relations', () => {
  const rel = (...r: RelationAlias[]) => new Map(r.map((x) => [x.item, x]));
  const all = [
    { alias: 'a1', category: 'kanepe' }, { alias: 'a2', category: 'sehpa' }, { alias: 'a3', category: 'tv-unitesi' }, { alias: 'a4', category: 'hali' },
    { alias: 'a5', category: 'bitki' }, { alias: 'a6', category: 'lambader' }, { alias: 'a7', category: 'berjer' },
  ];
  it('gives wall furniture and decor a free wall, a rug the seating group, and leaves others bare', () => {
    const out = forgottenDefaults({ items: all.filter((i) => ['a3', 'a4', 'a5', 'a7'].includes(i.alias)), all, relations: rel({ item: 'a1' }), room });
    expect(out.get('a3')!.against).toBeDefined();
    expect(out.get('a5')!.against).toBeDefined();
    expect(out.get('a4')!.under).toEqual(['a1', 'a2']);
    expect(out.has('a7')).toBe(false);
    const openingWalls = new Set(room.openings.map((o) => o.wallIndex));
    expect(openingWalls.has(out.get('a3')!.against!.wallIndex)).toBe(false);
    expect(out.get('a3')!.against!.wallIndex).not.toBe(out.get('a5')!.against!.wallIndex);
  });
  it('never touches an item that already has a relation entry; a forgotten lamp is handled by lampDefaults', () => {
    const relations = rel({ item: 'a3', zone: 'z-left' });
    expect(forgottenDefaults({ items: all, all, relations, room }).has('a3')).toBe(false);
    const lamp = lampDefaults({ lamps: ['a6'], seating: all, relations, room, zones: new Map() });
    expect(lamp.get('a6')!.beside!.itemId).toBe('a1');
  });
  it('the lamp default ignores non-seating items in the seating list', () => {
    expect(lampDefaults({ lamps: ['a6'], seating: all, relations: new Map(), room, zones: new Map() }).get('a6')!.beside!.itemId).toBe('a1');
  });
  it('the tolerant parser accepts an answer covering a third of the items and reports the rest as forgotten', () => {
    const items = ['a1', 'a2', 'a3', 'a4', 'a5', 'a6', 'a7'];
    const sets: TolerantSets = {
      items: new Set(items), refs: new Set(items), openings: new Set(), zones: new Set(['z-left']), wallCount: 4,
      anchors: new Map(items.map((a) => [a, ['FLOOR']])), curtains: new Set(),
    } as TolerantSets;
    const json = { relations: [{ item: 'a1', zone: 'z-left' }, { item: 'a2', beside: { itemId: 'a1', side: 'left' } }, { item: 'a3', zone: 'z-left' }] };
    expect(() => relationsParserTolerant(sets, { minUsableShare: a5MinUsableShare(7), max: 64 })(json)).toThrow('relations unusable');
    const out = relationsParserTolerant(sets, { minUsableShare: a5MinUsableShareTolerant(7), max: 64 })(json);
    expect(out.forgotten).toEqual(['a4', 'a5', 'a6', 'a7']);
    expect(a5MinUsableShareTolerant(2)).toBe(0);
  });
});
