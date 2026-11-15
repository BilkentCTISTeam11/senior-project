import { describe, expect, it } from 'vitest';
import { emptyScene, RoomDocumentSchema } from '@keyif/scene-schema';
import { summarizeCost } from '@keyif/scene-engine';
import { type Design, type Room } from '../generated/prisma/client';
import { hashToken, newToken, toPublicDesign, toPublicRoom } from './sharing.views';

describe('sharing view allowlists', () => {
  it('drops private database fields, scan metadata and unknown document fields', () => {
    const doc = RoomDocumentSchema.parse({
      schemaVersion: 1,
      source: 'CAPTURE',
      originClass: 'A',
      floorPolygon: [
        [0, 0],
        [4, 0],
        [4, 3],
        [0, 3],
      ],
      ceilingHeight: 3,
    });
    const room = {
      id: 'room',
      name: 'Room',
      userId: 'private-owner',
      source: 'CAPTURE',
      originClass: 'A',
      templateKey: 'private-key',
      ceilingHeight: 3,
      document: { ...doc, userId: 'private-owner', rawCapture: 'secret' },
    } as unknown as Room;
    const scene = emptyScene('room');
    const design = {
      id: 'design',
      name: 'Design',
      userId: 'private-owner',
      version: 99,
      thumbnailUrl: '/private-owner/capture',
      scene: { ...scene, userId: 'private-owner' },
      updatedAt: new Date(0),
    } as unknown as Design;
    const publicRoom = toPublicRoom(room);
    expect(publicRoom.area).toBe(12);
    expect(Object.keys(publicRoom).sort()).toEqual([
      'area',
      'ceilingHeight',
      'document',
      'id',
      'name',
    ]);
    const publicDesign = toPublicDesign(design, summarizeCost(scene, new Map()));
    expect(Object.keys(publicDesign).sort()).toEqual(['cost', 'id', 'name', 'scene', 'updatedAt']);
    const text = JSON.stringify({ publicRoom, publicDesign });
    for (const forbidden of [
      'private-owner',
      'source',
      'originClass',
      'capturedObjects',
      'templateKey',
      'rawCapture',
      'thumbnailUrl',
      'validation',
      '"version"',
    ])
      expect(text).not.toContain(forbidden);
  });
  it('P3-2g §5.5: keeps interior walls and their openings, and omits both when the room has none', () => {
    const base = {
      schemaVersion: 1,
      source: 'CAPTURE',
      originClass: 'A',
      floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]],
      ceilingHeight: 3,
    };
    const structures = [{ id: 'w', kind: 'WALL', shape: 'RECT', x: 2, z: 1.5, width: 2, depth: 0.1, rotationY: 0 }];
    const structureOpenings = [
      { id: 'so', structureId: 'w', type: 'DOOR', width: 0.8, height: 2, sillHeight: 0, offset: 0.5, swing: 'NONE', kind: 'DOOR' },
    ];
    const roomOf = (document: unknown) => ({ id: 'room', name: 'Room', ceilingHeight: 3, document }) as unknown as Room;
    const withWalls = toPublicRoom(roomOf(RoomDocumentSchema.parse({ ...base, structures, structureOpenings })));
    expect(withWalls.document.structures).toEqual(structures);
    expect(withWalls.document.structureOpenings).toEqual(structureOpenings);
    const plain = toPublicRoom(roomOf(RoomDocumentSchema.parse(base)));
    expect(plain.document).not.toHaveProperty('structures');
    expect(plain.document).not.toHaveProperty('structureOpenings');
  });
  it('P3-4: zones are not part of a public share view in v1, neither the key nor a zone name', () => {
    const zones = [{ id: 'kitchen', name: 'Gizli Mutfak', roomType: 'KITCHEN', polygon: [[2, 0], [4, 0], [4, 3], [2, 3]], source: 'USER' }];
    const doc = RoomDocumentSchema.parse({
      schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], ceilingHeight: 3, zones,
    });
    expect(doc.zones).toHaveLength(1);
    const publicRoom = toPublicRoom({ id: 'room', name: 'Room', ceilingHeight: 3, document: doc } as unknown as Room);
    expect(publicRoom.document).not.toHaveProperty('zones');
    expect(JSON.stringify(publicRoom)).not.toContain('Gizli Mutfak');
  });
  it('includes the wall ids (CV3-01a), so shared references resolve', () => {
    const walls = [{ id: 'a' }, { id: 'b' }, { id: 'c' }];
    const doc = RoomDocumentSchema.parse({
      schemaVersion: 1,
      source: 'CONFIGURATOR_POLYGON',
      originClass: 'C',
      floorPolygon: [
        [0, 0],
        [4, 0],
        [0, 3],
      ],
      ceilingHeight: 3,
      walls,
    });
    expect(toPublicRoom({ id: 'room', name: 'Room', ceilingHeight: 3, document: doc } as unknown as Room).document.walls).toEqual(walls);
  });
  it('hashes SHA-256 deterministically and generates independent 256-bit base64url values', () => {
    expect(hashToken('abc')).toBe(
      'ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad',
    );
    const token = newToken();
    expect(token).toMatch(/^[A-Za-z0-9_-]{43}$/);
    expect(Buffer.from(token, 'base64url')).toHaveLength(32);
    expect(newToken()).not.toBe(token);
    expect(hashToken(token)).toHaveLength(64);
  });
});
