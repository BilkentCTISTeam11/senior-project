import { RoomDocumentSchema, SceneDocumentSchema } from '@keyif/scene-schema';
import { describe, expect, it } from 'vitest';
import { LIGHT_REFERENCE_SIZE, lightReferenceRoom, lightReferenceScene } from './lightReference';

const p = (productId: string, width: number, depth: number, height: number) => ({ productId, assetVersion: 1, width, depth, height });

describe('LV-9 Faz 0 reference bedroom', () => {
  it('is a valid 3.2 x 3.6 m room with a south window and an east door', () => {
    const room = RoomDocumentSchema.parse(lightReferenceRoom());
    expect(room.floorPolygon).toEqual([[0, 0], [3.2, 0], [3.2, 3.6], [0, 3.6]]);
    expect(room.openings.map((o) => [o.type, o.wallIndex])).toEqual([['WINDOW', 2], ['DOOR', 1]]);
  });

  it('places the chandelier centred under the ceiling, keeps four cameras and the sun', () => {
    const scene = SceneDocumentSchema.parse(
      lightReferenceScene('room', { chandelier: p('ch', 0.76, 0.42, 0.65), bed: p('bed', 1.6, 2.0, 0.9), wardrobe: p('wr', 1.2, 0.6, 2.2), rug: p('rug', 1.6, 2.3, 0.01) }),
    );
    const ch = scene.items.find((i) => i.id === 'lref-chandelier')!;
    expect(ch.position).toEqual({ x: 1.6, y: LIGHT_REFERENCE_SIZE.ceilingHeight - 0.65, z: 1.8 });
    expect(scene.items).toHaveLength(4);
    expect(scene.cameras).toHaveLength(4);
    expect(scene.lighting.exterior).toMatchObject({ azimuth: 180, elevation: 35, mode: 'SUN' });
    for (const i of scene.items) {
      expect(i.position.x).toBeGreaterThan(0);
      expect(i.position.x).toBeLessThan(3.2);
      expect(i.position.z).toBeGreaterThan(0);
      expect(i.position.z).toBeLessThan(3.6);
    }
  });
});
