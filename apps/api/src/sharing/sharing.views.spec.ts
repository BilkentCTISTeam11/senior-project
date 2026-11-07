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
  it('05a5d: a shared design carries no price estimate, even with configured kitchen modules in the scene (Q6)', () => {
    const scene = {
      ...emptyScene('room'),
      items: [
        {
          id: 'm1', productId: 'tpl', variantId: null, assetVersion: 1, position: { x: 1, y: 0, z: 1 }, rotationY: 0,
          anchor: 'FLOOR' as const, origin: 'MANUAL' as const,
          config: { templateRev: 1, width: 0.6, height: 0.86, depth: 0.6, options: {}, frontFinish: 'white-matt' },
        },
      ],
    };
    const design = { id: 'd', name: 'D', scene, updatedAt: new Date(0), userId: 'u', version: 3 } as unknown as Design;
    const cost = summarizeCost(scene, new Map());
    const text = JSON.stringify(toPublicDesign(design, cost));
    expect(cost).not.toHaveProperty('estimate');
    expect(text).not.toMatch(/estimate|cardVersion/);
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
