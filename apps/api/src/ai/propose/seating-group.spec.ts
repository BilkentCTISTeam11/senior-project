import { describe, expect, it } from 'vitest';
import { emptyScene } from '@keyif/scene-schema';
import { CURRENT_POSE_LINE, relationsPrefix, relationsPrefixFor } from './stages/relations';
import type { ProductDims } from '@keyif/scene-engine';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import { designRuleOptions, planSeatingGroup, relationsContextEnabled, resolveIntent, seatingGeneratorEnabled, seatingGroupsEnabled, virtualSeatingItems, withVirtual, type VirtualInstance } from './seating-group';
/** Design review 2026-11-29: the living-room quality terms ride on seating.allSeatsView. */
const QUALITY = { aimArmchairs: true, centreTvWall: true, seatEndClear: true, coffeeComfort: true } as const;

describe('AI-29 seating group flag and helpers', () => {
  it('is off by default and only on for 1/true/on', () => {
    expect(seatingGroupsEnabled({})).toBe(false);
    expect(seatingGroupsEnabled({ AI_SEATING_GROUPS: '0' })).toBe(false);
    expect(seatingGroupsEnabled({ AI_SEATING_GROUPS: '1' })).toBe(true);
    expect(seatingGeneratorEnabled({})).toBe(true);
    expect(seatingGeneratorEnabled({ AI_SEATING_GENERATOR: '0' })).toBe(false);
  });

  it('auto means tv when a TV unit exists, else conversation; explicit intents win', () => {
    expect(resolveIntent('auto', ['kanepe', 'tv-unitesi'])).toBe('tv');
    expect(resolveIntent('auto', ['kanepe', 'sehpa'])).toBe('conversation');
    expect(resolveIntent('conversation', ['tv-unitesi'])).toBe('conversation');
    expect(resolveIntent('tv', [])).toBe('tv');
  });

  it('keeps the flag-off relations prefix and replaces only the seating line per intent', () => {
    expect(relationsPrefixFor()).toBe(relationsPrefix);
    expect(relationsPrefix).toContain('Seating and the TV unit always face each other');
    for (const intent of ['tv', 'conversation'] as const) {
      const prefix = relationsPrefixFor(intent);
      expect(prefix).not.toContain('Seating and the TV unit always face each other');
      expect(prefix).toContain('already placed by the server');
      expect(prefix.split('\n').length).toBe(relationsPrefix.split('\n').length);
    }
  });

  it('AI-31 D3: the current-pose line is added only on request, before the closing untrusted-data clause, for every intent', () => {
    for (const intent of [undefined, 'tv', 'conversation'] as const) {
      expect(relationsPrefixFor(intent, { currentPose: false })).toBe(relationsPrefixFor(intent));
      const on = relationsPrefixFor(intent, { currentPose: true });
      expect(on).toContain(CURRENT_POSE_LINE);
      expect(on.split('\n').length).toBe(relationsPrefixFor(intent).split('\n').length + 1);
      expect(on.replace(`${CURRENT_POSE_LINE}\n`, '')).toBe(relationsPrefixFor(intent));
    }
    expect(relationsContextEnabled({})).toBe(false);
    expect(relationsContextEnabled({ AI_RELATIONS_CONTEXT: '0' })).toBe(false);
    expect(relationsContextEnabled({ AI_RELATIONS_CONTEXT: 'on' })).toBe(true);
  });

  it('records an explicit fallback reason and never throws for an empty scene or a disabled generator', () => {
    const base = { room: {} as never, working: { ...emptyScene('00000000-0000-4000-8000-000000000001') }, products: new Map(), fixtures: new Map(), requests: [], requested: 'auto' as const };
    expect(planSeatingGroup({ ...base, rearrangeOnly: true, generator: false }).record.outcome).toBe('GENERATOR_OFF');
    const pins = planSeatingGroup({ ...base, rearrangeOnly: false, generator: true });
    expect(pins.record).toMatchObject({ outcome: 'FALLBACK', fallbackReason: 'NOT_REARRANGE_ONLY' });
    expect(pins.committed).toBeUndefined();
  });
});

describe('AI-29 step 2: virtual members for FULL_ROOM', () => {
  const dims = (categorySlug: string, width: number, depth: number, height: number, anchorType = 'FLOOR'): ProductDims => ({ productId: categorySlug, width, depth, height, categorySlug, anchorType, allowedAnchors: anchorType === 'SURFACE' ? ['SURFACE', 'FLOOR'] : [anchorType] } as ProductDims);
  const products = new Map<string, ProductDims>([
    ['sofa', dims('kanepe', 2.1, 0.95, 0.85)], ['chair', dims('berjer', 0.8, 0.85, 0.9)], ['table', dims('sehpa', 1, 0.6, 0.4)], ['rug', dims('hali', 2.4, 1.6, 0.02)],
    ['unit', { ...dims('tv-unitesi', 1.4, 0.42, 0.31), carriesItems: true }], ['tv', dims('televizyon', 0.9, 0.3, 0.55, 'SURFACE')], ['lamp', dims('lambader', 0.4, 0.4, 1.6)],
  ]);
  const inst = (requestId: string, productId: string, primaryAnchor: VirtualInstance['primaryAnchor'] = 'FLOOR'): VirtualInstance => ({ requestId, productId, variantId: null, assetVersion: 1, primaryAnchor });
  const room = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'TEMPLATE', originClass: 'C', floorPolygon: [[0, 0], [6, 0], [6, 5], [0, 5]], ceilingHeight: 2.6,
    openings: [{ id: 'entry', type: 'DOOR', wallIndex: 0, offset: 0.2, width: 0.8, height: 2.05, sillHeight: 0, swing: 'INWARD_LEFT' }], capturedObjects: [], raisedAreas: [], ceilingAreas: [] });
  const all = [inst('i-tv', 'tv', 'SURFACE'), inst('i-sofa', 'sofa'), inst('i-lamp', 'lamp'), inst('i-unit', 'unit'), inst('i-rug', 'rug'), inst('i-table', 'table'), inst('i-chair', 'chair')];

  it('builds AI-origin items at the room centre for seating, table, rug, unit and TV only, with the TV hosted on its unit', () => {
    const items = virtualSeatingItems(room, products, all);
    expect(items.map((i) => i.id).sort()).toEqual(['i-chair', 'i-rug', 'i-sofa', 'i-table', 'i-tv', 'i-unit']);
    for (const item of items) expect(item).toMatchObject({ origin: 'AI', rotationY: 0, position: expect.objectContaining({ x: 3, z: 2.5 }) });
    const tv = items.find((i) => i.id === 'i-tv')!;
    expect(tv).toMatchObject({ parentItemId: 'i-unit', anchor: 'SURFACE', position: expect.objectContaining({ y: 0.31 }) });
    expect(items.find((i) => i.id === 'i-sofa')).toMatchObject({ productId: 'sofa', variantId: null, assetVersion: 1, anchor: 'FLOOR' });
  });

  it('is deterministic in the input order and takes one table, rug and unit', () => {
    const extra = [...all, inst('i-table2', 'table'), inst('i-rug2', 'rug'), inst('i-unit2', 'unit')];
    const a = virtualSeatingItems(room, products, extra), b = virtualSeatingItems(room, products, [...extra].reverse());
    expect(a).toEqual(b);
    expect(a.map((i) => i.id)).not.toContain('i-table2');
    expect(a.map((i) => i.id)).not.toContain('i-rug2');
    expect(a.map((i) => i.id)).not.toContain('i-unit2');
  });

  it('leaves a wall-mounted TV with a unit, and a TV without a unit on a floor/wall anchor, as the generator expects', () => {
    expect(virtualSeatingItems(room, products, [inst('s', 'sofa'), inst('u', 'unit'), inst('t', 'tv', 'WALL')]).map((i) => i.id)).toEqual(['s', 'u']);
    const lone = virtualSeatingItems(room, products, [inst('s', 'sofa'), inst('t', 'tv', 'WALL')]);
    expect(lone.find((i) => i.id === 't')).toMatchObject({ anchor: 'WALL' });
    expect(lone.find((i) => i.id === 't')?.parentItemId).toBeUndefined();
    expect(virtualSeatingItems(room, products, [inst('s', 'sofa'), inst('t', 'tv', 'SURFACE')]).map((i) => i.id)).toEqual(['s']);
  });

  it('returns nothing for a room without seating furniture', () => {
    expect(virtualSeatingItems(room, products, [inst('l', 'lamp')])).toEqual([]);
  });

  it('lets the generator commit a group for the virtual members (FULL_ROOM wiring of planSeatingGroup)', () => {
    const virtual = virtualSeatingItems(room, products, all.filter((i) => i.requestId !== 'i-lamp'));
    const requests = virtual.map((v) => ({ itemId: v.id, productId: v.productId, variantId: v.variantId, assetVersion: v.assetVersion, anchor: v.anchor, priority: 5, essential: true }));
    const working = withVirtual({ ...emptyScene('00000000-0000-4000-8000-000000000001') }, virtual);
    const plan = planSeatingGroup({ room, working, products, fixtures: new Map(), requests, requested: 'auto', rearrangeOnly: true, allowMoveManual: false, generator: true });
    expect(plan.record.intent).toBe('tv');
    expect(plan.record.reasons, JSON.stringify(plan.record.rejected)).toEqual([]);
    expect(plan.record.outcome).toBe('COMMITTED');
    expect(plan.committed?.map((i) => i.id).sort()).toEqual(virtual.map((i) => i.id).sort());
    expect(plan.committed!.every((i) => Math.abs(Math.sin(i.rotationY * 2)) < 1e-6 || i.id === 'i-tv')).toBe(true);
    // The generator's result is the same on a second run (deterministic replay).
    const again = planSeatingGroup({ room, working, products, fixtures: new Map(), requests, requested: 'auto', rearrangeOnly: true, allowMoveManual: false, generator: true });
    expect(again.committed).toEqual(plan.committed);
  });

  it('falls back with NO_SEATING when no seating was selected', () => {
    const virtual = virtualSeatingItems(room, products, [inst('t', 'table'), inst('u', 'unit')]);
    const requests = virtual.map((v) => ({ itemId: v.id, productId: v.productId, variantId: v.variantId, assetVersion: v.assetVersion, anchor: v.anchor, priority: 5, essential: true }));
    const plan = planSeatingGroup({ room, working: withVirtual(emptyScene('00000000-0000-4000-8000-000000000001'), virtual), products, fixtures: new Map(), requests, requested: 'auto', rearrangeOnly: true, generator: true });
    expect(plan.record).toMatchObject({ outcome: 'FALLBACK', fallbackReason: 'NO_SEATING' });
    expect(plan.committed).toBeUndefined();
  });
});

describe('AI-31 T3b design-rule options of the generators', () => {
  it('are empty unless AI_DESIGN_RULES is active (off, shadow, unset, typos)', () => {
    for (const AI_DESIGN_RULES of [undefined, '', 'off', 'shadow', 'actvie']) expect(designRuleOptions({ AI_DESIGN_RULES })).toEqual({ seating: {}, dining: {} });
  });
  it('active turns the default guards on (D1: dining.servingPath, tv.screenGlare; seating.allSeatsView since the 2026-11-25 rating)', () => {
    expect(designRuleOptions({ AI_DESIGN_RULES: 'active' })).toEqual({ seating: { designRules: { screenGlare: true, allSeatsView: true, ...QUALITY } }, dining: { designRules: { servingPath: true, tableClearance: true } } });
  });
  it('AI-31 C2a: rugNoTable is present only when seating.rugCoversSeats is active', () => {
    expect(designRuleOptions({ AI_DESIGN_RULES: 'active', AI_DESIGN_RULES_OVERRIDES: 'seating.rugCoversSeats:active' }).seating)
      .toEqual({ designRules: { screenGlare: true, allSeatsView: true, ...QUALITY, rugNoTable: true } });
    for (const AI_DESIGN_RULES_OVERRIDES of [undefined, 'seating.rugCoversSeats:shadow', 'seating.rugCoversSeats:off']) {
      expect(designRuleOptions({ AI_DESIGN_RULES: 'active', AI_DESIGN_RULES_OVERRIDES }).seating).toEqual({ designRules: { screenGlare: true, allSeatsView: true, ...QUALITY } });
    }
  });
  it('a per-rule override switches one guard off', () => {
    expect(designRuleOptions({ AI_DESIGN_RULES: 'active', AI_DESIGN_RULES_OVERRIDES: 'dining.servingPath:shadow,tv.screenGlare:off' }))
      .toEqual({ seating: { designRules: { screenGlare: false, allSeatsView: true, ...QUALITY } }, dining: { designRules: { servingPath: false, tableClearance: true } } });
  });
});
