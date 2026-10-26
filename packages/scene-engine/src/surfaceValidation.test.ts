import { describe, expect, it } from 'vitest';
import {
  emptyScene,
  rectangularRoomPolygon,
  type PlacedItem,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import { previousSurfaceBindingsOf } from './surfaceBindings';
import { validateScene, type ProductDims } from './validation';
import fixtures from './fixtures/surface-support.json';

const room: RoomDocument = {
  schemaVersion: 1,
  source: 'CONFIGURATOR_RECT',
  originClass: 'C',
  floorPolygon: rectangularRoomPolygon(8, 8),
  ceilingHeight: 3,
  openings: [],
  capturedObjects: [],
  raisedAreas: [],
  ceilingAreas: [],
};
const host: PlacedItem = {
  id: 'host',
  productId: 'table',
  variantId: null,
  assetVersion: 1,
  anchor: 'FLOOR',
  position: { x: 4, y: 0, z: 4 },
  rotationY: 0,
  origin: 'MANUAL',
};
const guest: PlacedItem = {
  ...host,
  id: 'guest',
  productId: 'lamp',
  anchor: 'SURFACE',
  parentItemId: host.id,
  position: { x: 4, y: 1, z: 4 },
};
const scene = (items = [host, guest]): SceneDocument => ({ ...emptyScene('r'), items });
const dims = (enabled = true, extra: Partial<ProductDims> = {}) =>
  new Map<string, ProductDims>([
    [
      'table',
      {
        productId: 'table',
        width: 2,
        depth: 2,
        height: 1,
        anchorType: 'FLOOR',
        allowedAnchors: ['FLOOR', 'WALL'],
        carriesItems: enabled,
        ...extra,
      },
    ],
    [
      'replacement-table',
      {
        productId: 'replacement-table',
        width: 2,
        depth: 2,
        height: 1,
        anchorType: 'FLOOR',
        allowedAnchors: ['FLOOR', 'WALL'],
        carriesItems: false,
      },
    ],
    ['lamp', { productId: 'lamp', width: 0.2, depth: 0.2, height: 0.3, anchorType: 'SURFACE' }],
    ['other', { productId: 'other', width: 0.2, depth: 0.2, height: 0.3, anchorType: 'SURFACE' }],
  ]);
const check = (s = scene(), products = dims(), saved?: SceneDocument, r = room) =>
  validateScene(r, s, products, {
    skipWalkway: true,
    previousSurfaceBindings: saved && previousSurfaceBindingsOf(saved),
  });
const reasons = (s: SceneDocument) =>
  check(s)
    .issues.filter((i) => i.code === 'ANCHOR_SURFACE')
    .map((i) => i.details?.reason);

describe('surface graph, trusted identity and strict geometry', () => {
  it('accepts a valid host and requires capability for both MANUAL and AI', () => {
    expect(check().issues).toEqual([]);
    for (const origin of ['MANUAL', 'AI'] as const) {
      const result = check(scene([host, { ...guest, origin }]), dims(false));
      expect(result.ok).toBe(false);
      expect(result.issues).toContainEqual(
        expect.objectContaining({ code: 'ANCHOR_SURFACE', details: { reason: 'host-disabled' } }),
      );
    }
  });
  it.each([
    [[], 'missing-host'],
    [[{ ...guest, parentItemId: undefined }], 'missing-host'],
    [[{ ...guest, parentItemId: 'guest' }], 'self-host'],
    [[{ ...host, anchor: 'CEILING' }, guest], 'invalid-host'],
    [[{ ...host, anchor: 'SURFACE', parentItemId: 'guest' }, guest], 'invalid-host'],
    [[{ ...host, parentItemId: 'unrelated' }, guest], 'invalid-host'],
    [[host, guest, { ...guest, productId: 'missing' }], 'ambiguous-guest'],
    [[host, guest, { ...host, productId: 'missing' }], 'ambiguous-host'],
    [[{ ...host, productId: 'missing' }, guest], 'unknown-host'],
  ] as [PlacedItem[], string][])('fails closed for invalid raw graph %j', (items, reason) => {
    const proposed = items.length ? scene(items) : scene([guest]);
    expect(reasons(proposed)).toContain(reason);
    expect(previousSurfaceBindingsOf(proposed).has('guest')).toBe(reason === 'unknown-host');
  });
  it('permits only the same saved identity on disabled hosts; geometry is never grandfathered', () => {
    const saved = scene();
    expect(check(saved, dims(false), saved).issues).toEqual([
      expect.objectContaining({ code: 'SURFACE_HOST_NO_LONGER_ALLOWED', severity: 'WARNING' }),
    ]);
    for (const changed of [
      scene([host, { ...guest, id: 'new' }]),
      scene([host, { ...guest, productId: 'other' }]),
      scene([{ ...host, productId: 'other' }, guest]),
      scene([host, { ...host, id: 'host2' }, { ...guest, parentItemId: 'host2' }]),
      scene([host, guest, { ...host, productId: 'missing' }]),
    ])
      expect(check(changed, dims(false), saved).ok).toBe(false);
    const replacement = check(
      scene([{ ...host, productId: 'replacement-table' }, guest]),
      dims(false),
      saved,
    );
    expect(replacement.issues).toEqual([
      expect.objectContaining({ code: 'ANCHOR_SURFACE', details: { reason: 'host-disabled' } }),
    ]);
    expect(replacement.issues.some((i) => i.code === 'SURFACE_HOST_NO_LONGER_ALLOWED')).toBe(false);
    for (const position of [
      { ...guest.position, y: 1.01001 },
      { ...guest.position, y: NaN },
      { ...guest.position, y: Infinity },
      { ...guest.position, x: 5.5 },
    ])
      expect(check(scene([host, { ...guest, position }]), dims(false), saved).ok).toBe(false);
  });
  it('retains saved identity across valid transforms and all four wall normals (stored host rotation ignored)', () => {
    for (const [wallIndex, x, z, theta] of [
      [0, 4, 0.3, 0],
      [1, 7.7, 4, -Math.PI / 2],
      [2, 4, 7.7, Math.PI],
      [3, 0.3, 4, Math.PI / 2],
    ]) {
      const gx = x! + 0.6 * Math.cos(theta!) + 0.1 * Math.sin(theta!);
      const gz = z! - 0.6 * Math.sin(theta!) + 0.1 * Math.cos(theta!);
      const current = scene([
        {
          ...host,
          anchor: 'WALL',
          wallIndex,
          rotationY: theta! + Math.PI / 2,
          position: { x: x!, y: 0.5, z: z! },
        },
        { ...guest, position: { x: gx, y: 1.5, z: gz }, rotationY: theta! + 0.2 },
      ]);
      expect(check(current, dims(false, { depth: 0.6 }), scene()).issues).toEqual([
        expect.objectContaining({ code: 'SURFACE_HOST_NO_LONGER_ALLOWED' }),
      ]);
    }
  });
  it('rejects holes and uneven worker maps even for saved pairs and bounds-falls back for corrupt maps', () => {
    for (const name of ['holed', 'uneven']) {
      const map = fixtures.fixtures.find((f) => f.name === name)!.heightMap;
      expect(check(scene(), dims(false, { heightMap: map }), scene()).ok).toBe(false);
    }
    expect(check(scene(), dims(true, { heightMap: { n: 0 } as never })).ok).toBe(true);
  });
  it('pins base-height tolerance and emits one common-host guest overlap warning, no own-host collision', () => {
    expect(check(scene([host, { ...guest, position: { ...guest.position, y: 1.01 } }])).ok).toBe(
      true,
    );
    const result = check(scene([host, guest, { ...guest, id: 'guest2' }]));
    expect(result.ok).toBe(true);
    expect(result.issues).toEqual([
      expect.objectContaining({
        code: 'ITEM_OVERLAP',
        itemIds: ['guest', 'guest2'],
        details: { kind: 'surface-guests' },
      }),
    ]);
    const separate = check(
      scene([
        host,
        { ...host, id: 'host2' },
        guest,
        { ...guest, id: 'guest2', parentItemId: 'host2' },
      ]),
    );
    expect(separate.issues.some((i) => i.details?.kind === 'surface-guests')).toBe(false);
  });
  it('skips guest STEP_STRADDLE while keeping floor, ceiling, structure and opening checks', () => {
    const raised = {
      ...room,
      raisedAreas: [{ id: 'step', x: 4, z: 3, width: 1, depth: 2, elevation: 0.15 }],
    };
    const result = check(scene(), dims(), undefined, raised);
    expect(result.issues.filter((i) => i.code === 'STEP_STRADDLE').map((i) => i.itemIds)).toEqual([
      ['host'],
    ]);
    const belowFloor = check(
      scene([
        { ...host, position: { ...host.position, y: -1 } },
        { ...guest, position: { ...guest.position, y: 0 } },
      ]),
      dims(),
      undefined,
      raised,
    );
    expect(belowFloor.issues).toContainEqual(
      expect.objectContaining({ code: 'VERTICAL_BOUNDARY', itemIds: ['guest'] }),
    );
    const ceiling = check(scene(), dims(), undefined, { ...room, ceilingHeight: 1.1 });
    expect(ceiling.issues).toContainEqual(
      expect.objectContaining({ code: 'VERTICAL_BOUNDARY', itemIds: ['guest'] }),
    );
    const structure = check(scene(), dims(), undefined, {
      ...room,
      structures: [
        {
          id: 'column',
          kind: 'COLUMN',
          shape: 'RECT',
          x: 4,
          z: 4,
          width: 0.2,
          depth: 0.2,
          rotationY: 0,
        },
      ],
    });
    expect(structure.issues).toContainEqual(
      expect.objectContaining({ code: 'STRUCTURE_COLLISION', itemIds: ['guest'] }),
    );
    const nearWall = scene([
      { ...host, anchor: 'WALL', wallIndex: 0, position: { x: 4, y: 0, z: 1 } },
      { ...guest, position: { x: 4, y: 1, z: 0.02 } },
    ]);
    const window = {
      ...room,
      openings: [
        {
          id: 'window',
          type: 'WINDOW' as const,
          wallIndex: 0,
          offset: 3,
          width: 2,
          height: 1.5,
          sillHeight: 0.8,
          swing: 'NONE' as const,
        },
      ],
    };
    expect(check(nearWall, dims(), undefined, window).issues).toContainEqual(
      expect.objectContaining({ code: 'OPENING_FRAME_COLLISION', itemIds: ['guest'] }),
    );
  });
  it('derives saved bindings without mutating input and drops duplicates/invalid identities', () => {
    const saved = scene();
    const before = JSON.stringify(saved);
    expect([...previousSurfaceBindingsOf(saved)]).toEqual([
      ['guest', { productId: 'lamp', parentItemId: 'host', hostProductId: 'table' }],
    ]);
    expect(JSON.stringify(saved)).toBe(before);
    expect(previousSurfaceBindingsOf(scene([host, { ...guest, productId: '' }])).size).toBe(0);
  });
});
