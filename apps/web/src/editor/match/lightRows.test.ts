import { describe, expect, it } from 'vitest';
import type { PlacedItem } from '@keyif/scene-schema';
import { buildLightRows, ceilingLightCounts } from './lightRows';
import { entry, obj, scanRoom, scene } from './matchTestKit';

const light = (id: string, category: string, extra = {}) => obj(id, category, 1, 1, { anchor: 'CEILING', ...extra });
const placedItem = (id: string, origin: PlacedItem['origin']): PlacedItem => ({ id, productId: 'p', variantId: null, assetVersion: 1, anchor: 'CEILING', position: { x: 1, y: 2.5, z: 1 }, rotationY: 0, origin });

const room = scanRoom([
  light('s1', 'lighting.spotlight'), light('s2', 'lighting.spotlight'), light('s3', 'lighting.spotlight'),
  light('s-hidden', 'lighting.spotlight', { visible: false }), light('s-room', 'lighting.spotlight', { source: 'ROOMPLAN' }),
  light('ch', 'lighting.chandelier'), light('pe', 'lighting.pendant'),
  light('tr', 'lighting.track'), light('sc', 'lighting.wall_sconce', { anchor: 'WALL' }), light('fl', 'lighting.floor_lamp', { anchor: 'FLOOR' }),
  light('tl', 'lighting.table_lamp', { anchor: 'SURFACE' }), obj('sofa', 'seating.sofa', 2, 2),
]);
const proposal = { entries: ['s1', 's2', 's3', 'ch', 'pe', 'tr', 'sc', 'fl'].map((id) => entry(id)) };

describe('M9-4 P3 light rows', () => {
  it('counts visible detector marks per class (spot, chandelier with pendant, track, sconce, floor lamp); table lamps and other objects are not lights', () => {
    const rows = buildLightRows(room, proposal, scene());
    expect(rows.map((r) => [r.cls, r.scanned, r.placed])).toEqual([['spot', 3, 0], ['chandelier', 2, 0], ['track', 1, 0], ['sconce', 1, 0], ['floor', 1, 0]]);
    expect(ceilingLightCounts(rows)).toEqual({ scanned: 6, placed: 0 });
  });

  it('m counts only members replaced by a MATCH item (a user item or a missing item is not)', () => {
    const s = scene({
      items: [placedItem('i1', 'MATCH'), placedItem('i2', 'MATCH'), placedItem('i3', 'MANUAL')],
      capturedEdits: [{ capturedId: 's1', replacedByItemId: 'i1' }, { capturedId: 's2', replacedByItemId: 'i2' }, { capturedId: 's3', replacedByItemId: 'i3' }, { capturedId: 'ch', replacedByItemId: 'gone' }],
    });
    const rows = buildLightRows(room, proposal, s);
    expect(rows.find((r) => r.cls === 'spot')).toMatchObject({ scanned: 3, placed: 2 });
    expect(rows.find((r) => r.cls === 'chandelier')).toMatchObject({ placed: 0 });
    expect(ceilingLightCounts(rows)).toEqual({ scanned: 6, placed: 2 });
  });

  it('a placed floor lamp or wall sconce is no ceiling light: the default-spot offer needs a ceiling-type class with placed above 0', () => {
    const s = scene({ items: [placedItem('i1', 'MATCH'), placedItem('i2', 'MATCH')], capturedEdits: [{ capturedId: 'sc', replacedByItemId: 'i1' }, { capturedId: 'fl', replacedByItemId: 'i2' }] });
    const rows = buildLightRows(room, proposal, s);
    expect(rows.filter((r) => r.placed > 0).map((r) => r.cls)).toEqual(['sconce', 'floor']);
    expect(ceilingLightCounts(rows).placed).toBe(0);
  });

  it('a member the proposal has no entry for is not counted as placed, and a room without lights has no rows', () => {
    const s = scene({ items: [placedItem('i1', 'MATCH')], capturedEdits: [{ capturedId: 's1', replacedByItemId: 'i1' }] });
    expect(buildLightRows(room, { entries: [] }, s).find((r) => r.cls === 'spot')!.placed).toBe(0);
    expect(buildLightRows(room, null, s).find((r) => r.cls === 'spot')!.placed).toBe(0);
    expect(buildLightRows(scanRoom([obj('sofa', 'seating.sofa', 1, 1)]), proposal, scene())).toEqual([]);
  });
});
