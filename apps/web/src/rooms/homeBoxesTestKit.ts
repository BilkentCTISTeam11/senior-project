import type { HomeContentObject, HomeContents } from '@keyif/scene-engine';

/**
 * Test kit for the furniture boxes (P3-3e-3 S3): synthetic contents (no owner data) for the rooms `s-a`, `s-b` (level `l1`) and `s-c`
 * (level `l2`) of the 4 x 3 m test homes of HomeOverview.test / HomeDollhouse.test. Shape = the wire of `GET /homes/:id/contents`.
 */
export const obj = (over: Partial<HomeContentObject> & { i: string }): HomeContentObject => ({ c: 'seating.sofa', x: 1, y: 0, z: 1, w: 1, d: 0.5, h: 0.8, r: 0, ...over });

const L1_ROOMS = [
  {
    spaceId: 's-a',
    objects: [
      // The largest box of s-a comes first in the instance buffer (volume, then id).
      obj({ i: 'a-sofa', c: 'seating.sofa', x: 2, y: 0, z: 1.2, w: 1.8, d: 0.9, h: 0.8, r: 0.6, k: '#808080' }),
      obj({ i: 'a-table', c: 'tables.dining', x: 1, y: 0.1, z: 2, w: 0.8, d: 0.8, h: 0.7, r: -0.3 }),
      obj({ i: 'a-plant', c: 'decor.plant', x: 3.4, y: 0, z: 0.4, w: 0.3, d: 0.3, h: 1.2, r: 0 }),
    ],
  },
  { spaceId: 's-b', objects: [obj({ i: 'b-wardrobe', c: 'storage.wardrobe', x: 1.5, y: 0, z: 1, w: 1.2, d: 0.6, h: 2.0, r: 1.2 }), obj({ i: 'b-tv', c: 'electronics.tv', x: 3, y: 0.4, z: 1, w: 1, d: 0.1, h: 0.6, r: 0 })] },
];

/** What the API answers for level `l1` (rooms `s-a` 3 boxes, `s-b` 2 boxes). */
export const contentsL1 = (): HomeContents => ({ levelId: 'l1', truncated: 0, rooms: L1_ROOMS.map((r) => ({ spaceId: r.spaceId, objects: [...r.objects] })) });

/** What the API answers for level `l2` (room `s-c`, 2 boxes). */
export const contentsL2 = (): HomeContents => ({
  levelId: 'l2',
  truncated: 0,
  rooms: [{ spaceId: 's-c', objects: [obj({ i: 'c-bed', c: 'beds.bed', x: 2, y: 0, z: 1.5, w: 1.6, d: 2, h: 0.5, r: 0 }), obj({ i: 'c-lamp', c: 'decor.plant', x: 0.5, y: 0, z: 0.5, w: 0.4, d: 0.4, h: 1, r: 0 })] }],
});

/** sRGB component 0..1 to the linear working space three expects (`Color.setRGB(..., SRGBColorSpace)`). */
export const srgbToLinear = (c: number): number => (c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4);
