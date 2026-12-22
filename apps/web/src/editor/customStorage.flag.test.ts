import { describe, expect, it } from 'vitest';
import { emptyScene, rectangularRoomPolygon, type RoomDocument } from '@keyif/scene-schema';
import { useEditorStore } from './editor.store';

/** CV3-09a: `features.customStorage` reaches the store; it is off by default and per load (the storage tools of 09h read it). */
const room: RoomDocument = {
  schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: rectangularRoomPolygon(4, 3),
  ceilingHeight: 2.7, openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [],
};
const load = (extra: { customStorageEnabled?: boolean } = {}) =>
  useEditorStore.getState().load({ designId: 'd', roomId: 'r', name: 'D', version: 1, room, scene: emptyScene('r'), products: [], ...extra });

describe('customStorageEnabled', () => {
  it('is false by default and follows each load', () => {
    expect(useEditorStore.getState().customStorageEnabled).toBe(false);
    load({ customStorageEnabled: true });
    expect(useEditorStore.getState().customStorageEnabled).toBe(true);
    load();
    expect(useEditorStore.getState().customStorageEnabled).toBe(false);
  });
});
