import { describe, expect, it, vi } from 'vitest';
import { CapabilityClass, RoomSource } from '../generated/prisma/client';
import { RoomsService } from './rooms.service';

function makeHeavyRoomDocument(index: number) {
  return {
    schemaVersion: 1,
    name: `Oda ${index}`,
    source: 'CAPTURE' as const,
    originClass: 'A' as const,
    ceilingHeight: 2.8,
    floorPolygon: [
      [0, 0],
      [6, 0],
      [6, 5],
      [0, 5],
    ] as [number, number][],
    openings: [
      {
        id: `door-${index}`,
        wallIndex: 0,
        type: 'DOOR' as const,
        width: 0.9,
        height: 2.1,
        sillHeight: 0,
        offset: 0.5,
        swing: 'INWARD_LEFT' as const,
      },
    ],
    capturedObjects: Array.from({ length: 60 }, (_, j) => ({
      id: `obj-${index}-${j}`,
      category: 'seating.armchair',
      source: 'ROOMPLAN' as const,
      anchor: 'FLOOR' as const,
      width: 0.8,
      depth: 0.8,
      height: 0.9,
      position: { x: 1 + (j % 4), y: 0, z: 1 + Math.floor(j / 4) * 0.2 },
      rotationY: 0,
      visible: true,
    })),
    structures: [
      {
        id: `col-${index}`,
        kind: 'COLUMN' as const,
        x: 2,
        z: 2,
        width: 0.4,
        depth: 0.4,
        rotationY: 0,
        height: 2.8,
      },
    ],
    raisedAreas: [
      {
        id: `raised-${index}`,
        x: 0,
        z: 0,
        width: 2,
        depth: 2,
        elevation: 0.2,
      },
    ],
    ceilingAreas: [
      {
        id: `ceil-${index}`,
        x: 0,
        z: 0,
        width: 2,
        depth: 2,
        elevation: 2.5,
      },
    ],
    zones: [
      {
        id: `zone-${index}`,
        name: 'Oturma',
        roomType: 'LIVING' as const,
        source: 'USER' as const,
        polygon: [
          [0, 0],
          [3, 0],
          [3, 3],
          [0, 3],
        ] as [number, number][],
      },
    ],
  };
}

describe('RoomsService.listMine document integrity', () => {
  it('preserves full room document fields (capturedObjects, raisedAreas, ceilingAreas, walls) without faking empty arrays', async () => {
    const docWithWalls = {
      ...makeHeavyRoomDocument(0),
      walls: [
        { id: 'w-0' },
        { id: 'w-1' },
        { id: 'w-2' },
        { id: 'w-3' },
      ],
    };
    const rooms = [
      {
        id: 'room-0',
        userId: 'user-1',
        name: 'Oda 0',
        source: RoomSource.CAPTURE,
        originClass: CapabilityClass.A,
        isTemplate: false,
        templateKey: null,
        ceilingHeight: 2.8,
        document: docWithWalls,
        captureStatus: 'VALIDATED',
        captureReport: { version: 1, checkedAt: '2026-10-01T00:00:00Z', rulesVersion: 1, items: [] },
        createdAt: new Date('2026-10-01T00:00:00Z'),
        updatedAt: new Date('2026-10-02T00:00:00Z'),
        _count: { designs: 2 },
        space: { id: 'space-0', homeId: 'home-1' },
      },
    ];

    const prisma = { room: { findMany: vi.fn().mockResolvedValue(rooms) } } as unknown as ConstructorParameters<typeof RoomsService>[0];
    const service = new RoomsService(
      prisma,
      {} as never,
      {} as never,
      {} as never,
      1,
      {} as never,
      {} as never,
      {} as never,
    );

    const list = await service.listMine('user-1');
    expect(list).toHaveLength(1);

    const firstDoc = list[0]!.document;
    expect(firstDoc.floorPolygon).toHaveLength(4);
    expect(firstDoc.openings).toHaveLength(1);
    expect(firstDoc.capturedObjects).toHaveLength(60);
    expect(firstDoc.structures).toHaveLength(1);
    expect(firstDoc.raisedAreas).toHaveLength(1);
    expect(firstDoc.ceilingAreas).toHaveLength(1);
    expect(firstDoc.zones).toHaveLength(1);
    expect(firstDoc.walls).toHaveLength(4);
  });
});
