import type { PlacedItem } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { detectGroups } from '../groups';
import type { LayoutRelation } from '../relations';
import { toLayoutGroups } from './adapter';
import { PI, PRODUCTS, build, diningAt, dims, item, living } from './kit.fixture';
import { LEGACY_GRAPH_OPTIONS } from './types';

/*
 * AI-33 Phase 2, agent C: the legacy adapter (design 4.4). Parity: with LEGACY_GRAPH_OPTIONS and legacyFocal, toLayoutGroups deep-equals
 * detectGroups on fixtures without reading corners, two-table or shared-rug ambiguity.
 */
const products = new Map([...PRODUCTS, ['pendant', dims('pendant', 0.5, 0.5, 0.6, 'avize-sarkit', 'CEILING')], ['pouf', dims('pouf', 0.5, 0.5, 0.45, 'puf')],
  ['stool', dims('stool', 0.4, 0.4, 0.75, 'tabure')]]);
const legacyOf = (items: PlacedItem[], relations: LayoutRelation[] = []) =>
  detectGroups(items.map((i) => ({ id: i.id, productId: i.productId, anchor: i.anchor })), products, relations);
const adapted = (items: PlacedItem[], relations: LayoutRelation[] = [], noBaseline = false) =>
  toLayoutGroups(build(items, { relations, options: LEGACY_GRAPH_OPTIONS, products, noBaseline }), { legacyFocal: true });

const FIXTURES: [string, PlacedItem[], LayoutRelation[]][] = [
  ['living', living(), []],
  ['living, LLM facing', living(), [{ item: 'sofa', facing: 'unit' }]],
  ['living + dining', [...living(), ...diningAt('d', 3, 1.8, 4)], []],
  ['living + dining + armchairs + side by edge', [...living(), ...diningAt('d', 3, 1.8, 6), item('a1', 'armchair', 1.4, 3.2, PI / 2),
    item('a2', 'armchair', 4.6, 3.2, -PI / 2), item('side', 'side', 4.3, 4.4), item('pouf', 'pouf', 3, 2.5)],
    [{ item: 'side', beside: { itemId: 'sofa', side: 'right', gapM: 0.1 } }]],
  ['armchairs only', [item('a1', 'armchair', 2, 2, 0), item('a2', 'berjer', 3, 2, 0), item('coffee', 'coffee', 2.5, 3)], []],
  ['bedroom', [item('bed', 'bed', 2, 1.07), item('ns1', 'ns', 0.85, 0.2), item('ns2', 'ns', 3.15, 0.2), item('ns3', 'ns', 4, 0.2),
    item('wardrobe', 'wardrobe', 2, 4.2, PI), item('rug', 'rug', 2, 2.5)], []],
  ['desk + dining + stool', [item('desk', 'desk', 1, 0.35), item('dc', 'deskChair', 1, 1, PI), item('stool', 'stool', 5, 4),
    ...diningAt('', 4, 2.5, 3), item('pendant', 'pendant', 4, 2.5, 0, { anchor: 'CEILING' })], []],
  ['bar stool by edge, pendant over living', [...living(), item('stool', 'stool', 5, 1), item('desk', 'desk', 5, 0.35),
    item('pendant', 'pendant', 3, 3.2, 0, { anchor: 'CEILING' })], [{ item: 'stool', beside: { itemId: 'desk', side: 'left', gapM: 0.1 } }]],
  ['chained edge to a member', [...living(), item('a1', 'armchair', 1.4, 3.2, PI / 2), item('side', 'side', 0.8, 3.2)],
    [{ item: 'side', beside: { itemId: 'a1', side: 'left', gapM: 0.1 } }]],
];

describe('legacy adapter', () => {
  for (const [name, items, relations] of FIXTURES) {
    it(`parity with detectGroups under LEGACY_GRAPH_OPTIONS: ${name}`, () => {
      expect(adapted(items, relations)).toEqual(legacyOf(items, relations));
      expect(adapted(items, relations, true)).toEqual(legacyOf(items, relations));
    });
  }

  it('default options: a reading group is dropped; legacyFocal hides a template-bound focal, keeps an LLM one', () => {
    const items = [...living({ coffee: false }), item('berjer', 'berjer', 0.55, 0.55, PI / 2), item('lamp', 'lamp', 0.4, 1.4)];
    const g = build(items, { products });
    expect(g.groups.some((x) => x.kind === 'reading')).toBe(true);
    const groups = toLayoutGroups(g);
    expect(groups.map((x) => x.anchor)).toEqual(['sofa']);
    expect(groups[0]!.members).toEqual([{ id: 'unit', role: 'focal', viaEdge: false }]);
    expect(toLayoutGroups(g, { legacyFocal: true })[0]!.members).toEqual([]);
    const llm = build(items, { products, relations: [{ item: 'sofa', facing: 'unit' }] });
    expect(toLayoutGroups(llm, { legacyFocal: true })[0]!.members).toEqual([{ id: 'unit', role: 'focal', viaEdge: true }]);
  });

  it('work maps to desk, sleeping to bed; work-zone extras without a legacy role are dropped', () => {
    const items = [item('desk', 'desk', 2, 0.35), item('dc', 'deskChair', 2, 1, PI), item('shelf', 'shelf', 0.6, 0.5, PI / 2), item('bed', 'bed', 2, 3.5)];
    const groups = toLayoutGroups(build(items, { products }));
    expect(groups.map((x) => [x.type, x.anchor])).toEqual([['bed', 'bed'], ['desk', 'desk']]);
    expect(groups[1]!.members).toEqual([{ id: 'dc', role: 'seat', viaEdge: false }]);
  });
});
