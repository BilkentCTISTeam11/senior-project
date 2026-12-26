import { describe, expect, it } from 'vitest';
import { type TFunction } from 'i18next';
import { type RoomDocument } from '@keyif/scene-schema';
import { dimensionChanges } from './pendingDimensions';

const t = ((key: string, args?: { n?: number }) => (args?.n ? `${key}#${args.n}` : key)) as unknown as TFunction;
const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C',
  floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], ceilingHeight: 2.6,
  openings: [
    { id: 'd1', type: 'DOOR', wallIndex: 0, offset: 0.5, width: 0.9, height: 2.1, sillHeight: 0, swing: 'NONE' },
    { id: 'w1', type: 'WINDOW', wallIndex: 1, offset: 1, width: 1.2, height: 1.2, sillHeight: 0.9, swing: 'NONE' },
  ],
  capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const lines = (next: Partial<RoomDocument>, options: Parameters<typeof dimensionChanges>[4] = { rect: true }, saved = room) =>
  dimensionChanges(t, 'tr', saved, { ...saved, ...next }, options).map((c) => [c.label, c.before, c.after]);

describe('dimensionChanges', () => {
  it('lists nothing for the same room, a sub-centimetre difference included', () => {
    expect(lines({})).toEqual([]);
    expect(lines({ ceilingHeight: 2.6001 })).toEqual([]);
  });

  it('height, width and depth with old and new value', () => {
    expect(lines({ ceilingHeight: 2.8, floorPolygon: [[0, 0], [4.5, 0], [4.5, 3], [0, 3]] })).toEqual([
      ['editor.dimensionChanges.width', '4,00', '4,50 m'],
      ['editor.dimensionChanges.ceiling', '2,60', '2,80 m'],
    ]);
  });

  it('a free outline names its walls', () => {
    expect(lines({ floorPolygon: [[0, 0], [4, 0], [4, 3.4], [0, 3]] }, { rect: false })[0]).toEqual(['editor.ceilingStep.wallOption#2', '3,00', '3,40 m']);
  });

  it('openings: changed measures, added and removed, numbered within their type', () => {
    expect(
      lines({ openings: [{ ...room.openings[1]!, width: 1.4, sillHeight: 1, offset: 1.2 }, { id: 'w2', type: 'WINDOW', wallIndex: 2, offset: 1, width: 1, height: 1, sillHeight: 1, swing: 'NONE' }] }),
    ).toEqual([
      ['editor.openingTypes.DOOR 1', null, 'editor.dimensionChanges.removed'],
      ['editor.openingTypes.WINDOW 1 editor.dimensionChanges.attr.width', '1,20', '1,40 m'],
      ['editor.openingTypes.WINDOW 1 editor.dimensionChanges.attr.sill', '0,90', '1,00 m'],
      ['editor.openingTypes.WINDOW 1 editor.dimensionChanges.attr.offset', '1,00', '1,20 m'],
      ['editor.openingTypes.WINDOW 2', null, 'editor.dimensionChanges.added'],
    ]);
  });

  it('raised and dropped areas and the frame: added, removed, changed', () => {
    const area = { id: 'a1', x: 0, z: 0, width: 1, depth: 1, elevation: 0.15 };
    const saved: RoomDocument = { ...room, raisedAreas: [area], ceilingFrame: { width: 0.3, elevation: 0.15 } };
    expect(lines({ raisedAreas: [{ ...area, elevation: 0.2 }], ceilingAreas: [{ ...area, id: 'c1' }], ceilingFrame: undefined }, { rect: true }, saved)).toEqual([
      ['editor.dimensionChanges.raised#1 editor.dimensionChanges.attr.elevation', '0,15', '0,20 m'],
      ['editor.dimensionChanges.dropped#1', null, 'editor.dimensionChanges.added'],
      ['editor.dimensionChanges.frame', null, 'editor.dimensionChanges.removed'],
    ]);
    expect(lines({ raisedAreas: [] }, { rect: true }, saved)).toEqual([['editor.dimensionChanges.raised#1', null, 'editor.dimensionChanges.removed']]);
    // A change no measure shows (a sloped edge) still says so; a `split: null` twin of the stored area does not.
    expect(lines({ raisedAreas: [{ ...area, split: null } as never] }, { rect: true }, saved)).toEqual([]);
    expect(lines({ raisedAreas: [{ ...area, transition: { type: 'CHAMFER', run: 0.1 } } as never] }, { rect: true }, saved)).toEqual([
      ['editor.dimensionChanges.raised#1', null, 'editor.dimensionChanges.edited'],
    ]);
  });

  it('the room name', () => {
    expect(lines({}, { rect: true, name: { before: 'Salon', after: 'Oturma' } })).toEqual([['editor.dimensionChanges.name', 'Salon', 'Oturma']]);
  });
});
