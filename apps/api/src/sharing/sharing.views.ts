import { RoomDocumentSchema, SceneDocumentSchema } from '@keyif/scene-schema';
import { areasWithoutDisplayKeys, polygonArea, type CostSummary } from '@keyif/scene-engine';
import { type Design, type Room } from '../generated/prisma/client';
import { createHash, randomBytes } from 'node:crypto';

export const hashToken = (token: string): string =>
  createHash('sha256').update(token).digest('hex');
export const newToken = (): string => randomBytes(32).toString('base64url');

export function toPublicDesign(design: Design, cost: CostSummary) {
  return {
    id: design.id,
    name: design.name,
    scene: SceneDocumentSchema.parse(design.scene),
    updatedAt: design.updatedAt.toISOString(),
    cost,
  };
}

export function toPublicRoom(room: Room) {
  // raw-room: the public room is facts only, never merged (§6.2); the viewer merges the design layer client-side
  const doc = RoomDocumentSchema.parse(room.document);
  const area = polygonArea(doc.floorPolygon);
  return {
    id: room.id,
    name: room.name,
    area: Math.round(area * 100) / 100,
    ceilingHeight: room.ceilingHeight,
    document: {
      schemaVersion: doc.schemaVersion,
      floorPolygon: doc.floorPolygon,
      ceilingHeight: doc.ceilingHeight,
      openings: doc.openings,
      // LV-8a: geometry only. `groupId` / `preset` (and LV-3s `origin`) are display-only editor data and are not shared.
      raisedAreas: areasWithoutDisplayKeys(doc.raisedAreas) ?? [],
      ceilingAreas: areasWithoutDisplayKeys(doc.ceilingAreas) ?? [],
      // LV-3s: provenance (`origin`) is not shared.
      ...(doc.ceilingFrame ? { ceilingFrame: (({ origin: _origin, ...frame }) => frame)(doc.ceilingFrame) } : {}),
      ...(doc.structures ? { structures: doc.structures } : {}),
      // P3-2g §5.5: the doors/windows of those interior walls, geometry only, as for `openings`.
      ...(doc.structureOpenings ? { structureOpenings: doc.structureOpenings } : {}),
      ...(doc.walls ? { walls: doc.walls } : {}),
    },
  };
}
