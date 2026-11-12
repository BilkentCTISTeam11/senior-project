import { RoomDocumentSchema, SceneDocumentSchema } from '@keyif/scene-schema';
import { polygonArea, type CostSummary } from '@keyif/scene-engine';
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
      raisedAreas: doc.raisedAreas,
      ceilingAreas: doc.ceilingAreas,
      ...(doc.ceilingFrame ? { ceilingFrame: doc.ceilingFrame } : {}),
      ...(doc.structures ? { structures: doc.structures } : {}),
      // P3-2g §5.5: the doors/windows of those interior walls, geometry only, as for `openings`.
      ...(doc.structureOpenings ? { structureOpenings: doc.structureOpenings } : {}),
      ...(doc.walls ? { walls: doc.walls } : {}),
    },
  };
}
