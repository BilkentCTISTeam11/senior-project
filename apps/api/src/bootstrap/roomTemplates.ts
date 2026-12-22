import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { RoomDocumentSchema } from '@keyif/scene-schema';
import {
  CapabilityClass,
  type Prisma,
  type PrismaClient,
  RoomSource,
} from '../generated/prisma/client';

/**
 * Room templates ("Hazır oda şablonları" in the onboarding): global rows with `isTemplate = true`, no owner, no
 * storage objects, no products. Shared by the development seed and the production bootstrap.
 */
interface RoomIndexEntry {
  key: string;
  name: string;
  file: string;
}

/**
 * Walks up from `from` to the first directory holding `assets/rooms/index.json`: `apps/api/assets/rooms` in a checkout,
 * `/app/api/assets/rooms` in the API image. Runtime assets, not seed data (the image ships no `seed/`).
 */
export function findRoomTemplatesDir(from: string = __dirname): string | null {
  let dir = path.resolve(from);
  for (;;) {
    const candidate = path.join(dir, 'assets', 'rooms');
    if (existsSync(path.join(candidate, 'index.json'))) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) return null;
    dir = parent;
  }
}

/** Key-order independent JSON, so a jsonb round trip does not look like a change. */
function canonical(value: unknown): string {
  return JSON.stringify(value, (_key, v: unknown) =>
    v && typeof v === 'object' && !Array.isArray(v)
      ? Object.fromEntries(
          Object.entries(v as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : 1)),
        )
      : v,
  );
}

/**
 * Upserts the templates. A template that already equals the file (name, document, openings count) is left alone, so a
 * re-run changes no row, no timestamp and no opening id.
 */
export async function seedRoomTemplates(
  prisma: Pick<PrismaClient, 'room' | 'roomOpening'>,
  dir: string,
): Promise<{ templates: number; openings: number }> {
  const index = JSON.parse(readFileSync(path.join(dir, 'index.json'), 'utf8')) as RoomIndexEntry[];
  let openingCount = 0;

  for (const entry of index) {
    // Wall ids are minted per room (CV3-01a); a template never carries them, so a copy mints its own.
    // raw-room: seeds the facts of a room template, no design involved
    const { walls: _walls, ...document } = RoomDocumentSchema.parse(
      JSON.parse(readFileSync(path.join(dir, entry.file), 'utf8')),
    );
    const jsonDocument = document as unknown as Prisma.InputJsonValue;
    const floorPolygon = document.floorPolygon as unknown as Prisma.InputJsonValue;
    const existing = await prisma.room.findUnique({
      where: { templateKey: entry.key },
      include: { _count: { select: { openings: true } } },
    });
    if (
      existing &&
      !existing.deletedAt &&
      existing.isTemplate &&
      existing.userId === null &&
      existing.name === entry.name &&
      existing.schemaVersion === document.schemaVersion &&
      existing.ceilingHeight === document.ceilingHeight &&
      existing._count.openings === document.openings.length &&
      canonical(existing.document) === canonical(document) &&
      canonical(existing.floorPolygon) === canonical(document.floorPolygon)
    ) {
      openingCount += document.openings.length;
      continue;
    }
    const room = await prisma.room.upsert({
      where: { templateKey: entry.key },
      create: {
        userId: null,
        name: entry.name,
        source: RoomSource.TEMPLATE,
        originClass: CapabilityClass.C,
        isTemplate: true,
        templateKey: entry.key,
        floorPolygon,
        ceilingHeight: document.ceilingHeight,
        document: jsonDocument,
        schemaVersion: document.schemaVersion,
      },
      update: {
        userId: null,
        name: entry.name,
        source: RoomSource.TEMPLATE,
        originClass: CapabilityClass.C,
        isTemplate: true,
        floorPolygon,
        ceilingHeight: document.ceilingHeight,
        document: jsonDocument,
        schemaVersion: document.schemaVersion,
        deletedAt: null,
      },
    });

    await prisma.roomOpening.deleteMany({ where: { roomId: room.id } });
    if (document.openings.length > 0) {
      await prisma.roomOpening.createMany({
        data: document.openings.map((opening) => ({
          roomId: room.id,
          wallIndex: opening.wallIndex,
          type: opening.type,
          width: opening.width,
          height: opening.height,
          sillHeight: opening.sillHeight,
          offset: opening.offset,
          swing: opening.swing,
        })),
      });
    }
    openingCount += document.openings.length;
  }
  return { templates: index.length, openings: openingCount };
}
