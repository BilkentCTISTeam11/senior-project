import { readFileSync } from 'node:fs';
import { join } from 'node:path';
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

  it('P3-3e-3 S2 guard: a room\'s furniture (captured objects, their categories, colours and the design\'s edits) never reaches a public view, and sharing has no contents route', () => {
    const doc = RoomDocumentSchema.parse({
      schemaVersion: 1,
      source: 'CAPTURE',
      originClass: 'A',
      floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]],
      ceilingHeight: 3,
      capturedObjects: [
        { id: 'obj-private-1', category: 'beds.bed', rawCategory: 'bed', anchor: 'FLOOR', width: 2, depth: 1.6, height: 0.5, position: { x: 1, y: 0, z: 1 }, rotationY: 0, colorHex: '#123abc' },
        { id: 'obj-private-2', category: 'electronics.tv', width: 1, depth: 0.1, height: 0.6, position: { x: 3, y: 1, z: 1 }, rotationY: 0 },
      ],
    });
    expect(doc.capturedObjects).toHaveLength(2);
    const room = { id: 'room', name: 'Room', ceilingHeight: 3, document: doc } as unknown as Room;
    const scene = { ...emptyScene('room'), capturedEdits: [{ capturedId: 'obj-private-1', hidden: true }] };
    const design = { id: 'design', name: 'Design', scene, updatedAt: new Date(0) } as unknown as Design;
    const publicRoom = toPublicRoom(room);
    expect(Object.keys(publicRoom.document)).not.toContain('capturedObjects');
    const text = JSON.stringify({ publicRoom, publicDesign: toPublicDesign(design, summarizeCost(scene, new Map())) });
    for (const forbidden of ['beds.bed', 'electronics.tv', '#123abc', 'capturedObjects']) expect(text).not.toContain(forbidden);
    // The shared scene keeps its `capturedEdits` (ids only, as before); the room view carries no object id at all.
    expect(JSON.stringify(publicRoom)).not.toContain('obj-private');
    expect(readFileSync(join(__dirname, 'sharing.controller.ts'), 'utf8')).not.toMatch(/contents/i);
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
  it('LV-8k: passes the wall thickness through (a shared room draws the same bodies)', () => {
    const walls = [{ id: 'a', thickness: 0.25 }, { id: 'b' }, { id: 'c', thickness: 0.6 }];
    const doc = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CONFIGURATOR_POLYGON', originClass: 'C', floorPolygon: [[0, 0], [4, 0], [0, 3]], ceilingHeight: 3, walls });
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
  it('LV-8a: shares area geometry (holes, bands, polygons) but omits the display-only groupId and preset', () => {
    const ring = {
      id: 'ring', x: 1, z: 1, width: 2, depth: 2, elevation: 0.2,
      polygon: [[1, 1], [3, 1], [3, 3], [1, 3]], holes: [[[1.5, 1.5], [1.5, 2.5], [2.5, 2.5], [2.5, 1.5]]],
      groupId: 'g1', preset: { kind: 'SOME_FUTURE_KIND', params: { n: 2 } },
    };
    const coffer = { id: 'c', x: 0.5, z: 0.5, width: 1, depth: 1, elevation: 0.1, groupId: 'g2' };
    const room = {
      id: 'room', name: 'Room', ceilingHeight: 3,
      document: RoomDocumentSchema.parse({
        schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]], ceilingHeight: 3,
        raisedAreas: [ring], ceilingAreas: [coffer],
      }),
    } as unknown as Room;
    const shared = toPublicRoom(room).document;
    expect(shared.raisedAreas[0]).toMatchObject({ id: 'ring', holes: ring.holes, polygon: ring.polygon });
    expect(shared.raisedAreas[0]).not.toHaveProperty('groupId');
    expect(shared.raisedAreas[0]).not.toHaveProperty('preset');
    expect(shared.ceilingAreas[0]).not.toHaveProperty('groupId');
    // The stored document is not mutated.
    expect((room.document as { raisedAreas: { groupId?: string }[] }).raisedAreas[0]!.groupId).toBe('g1');
  });
  it('LV-3s: a share view omits `origin` from areas and the ceiling frame', () => {
    const origin = { source: 'SCAN', scanElevation: 0.3, analysis: 'lv2-1' };
    const room = {
      id: 'room', name: 'Room', ceilingHeight: 3,
      document: RoomDocumentSchema.parse({
        schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]], ceilingHeight: 3,
        raisedAreas: [{ id: 'r', x: 1, z: 1, width: 1, depth: 1, elevation: 0.3, origin }],
        ceilingAreas: [{ id: 'c', x: 2, z: 2, width: 1, depth: 1, elevation: 0.1, origin }],
        ceilingFrame: { width: 0.3, elevation: 0.1, origin },
      }),
    } as unknown as Room;
    const shared = toPublicRoom(room).document;
    expect(shared.raisedAreas[0]).not.toHaveProperty('origin');
    expect(shared.ceilingAreas[0]).not.toHaveProperty('origin');
    expect(shared.ceilingFrame).toEqual({ width: 0.3, elevation: 0.1 });
    expect((room.document as { ceilingFrame: { origin?: unknown } }).ceilingFrame.origin).toEqual(origin);
  });
  it('LV-8d: a frame profile is shared as stored (geometry), without the origin', () => {
    const profile = [{ run: 0.4, drop: 0.2 }, { run: 0.3, drop: 0.2 }];
    const room = {
      id: 'room', userId: 'u', name: 'n', isTemplate: false,
      document: RoomDocumentSchema.parse({
        schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: [[0, 0], [4, 0], [4, 4], [0, 4]], ceilingHeight: 3,
        ceilingFrame: { width: 0.7, elevation: 0.2, profile, origin: { source: 'SCAN' } },
      }),
    } as unknown as Room;
    expect(toPublicRoom(room).document.ceilingFrame).toEqual({ width: 0.7, elevation: 0.2, profile });
  });
  it('P3-9 S5 guard: the home exterior settings (roof, facade, plot, seed) never reach a public view — the views are built from the room and the design only', () => {
    const exterior = { v: 1, roof: { type: 'GABLE', scope: 'TOP' }, plot: { style: 'CITY', seed: 424242 } };
    const doc = RoomDocumentSchema.parse({ schemaVersion: 1, source: 'CAPTURE', originClass: 'A', floorPolygon: [[0, 0], [4, 0], [4, 3], [0, 3]], ceilingHeight: 3 });
    // A caller that mistakenly hands over a home-shaped row (or a document with a stray key) still leaks nothing.
    const room = { id: 'room', name: 'Room', ceilingHeight: 3, exterior, home: { exterior }, document: { ...doc, exterior } } as unknown as Room;
    const design = { id: 'design', name: 'Design', scene: emptyScene('room'), updatedAt: new Date('2026-11-15T10:00:00Z'), exterior } as unknown as Design;
    const text = JSON.stringify({ room: toPublicRoom(room), design: toPublicDesign(design, summarizeCost(emptyScene('room'), new Map())) });
    for (const forbidden of ['exterior', '424242', 'GABLE', 'SUBURB', 'CITY']) expect(text).not.toContain(forbidden);
  });
});
