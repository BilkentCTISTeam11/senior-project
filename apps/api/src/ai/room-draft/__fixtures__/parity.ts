import { RoomDocumentSchema } from '@keyif/scene-schema';
import { plainToInstance } from 'class-transformer';
import { validate } from 'class-validator';
import { vi } from 'vitest';
import { CreatePolygonRoomDto, CreateRectRoomDto } from '../../../rooms/dto/room.dto';
import { RoomsService } from '../../../rooms/rooms.service';
import type { RoomDraft } from '../room-plan.normalize';

/**
 * Runs the real `RoomsService.createRect` / `createPolygon` against a mocked Prisma and returns the document it would store.
 * Throws whatever create throws, so a drift between the normaliser and `buildDocument` fails the test that calls it.
 */
export async function storedByCreate(draft: RoomDraft) {
  const create = vi.fn(async ({ data }: { data: { document: unknown; name: string } }) => ({
    id: 'room-1', userId: 'u1', name: data.name, source: 'X', originClass: 'C', isTemplate: false, templateKey: null,
    ceilingHeight: 2.7, document: data.document, captureStatus: null, captureReport: null, createdAt: new Date(), updatedAt: new Date(),
  }));
  const tx = { room: { create } };
  const homes = { createForRoom: vi.fn(async () => ({ homeId: 'home-1', spaceId: 'space-1' })) };
  const prisma = { ...tx, $transaction: async (fn: (client: typeof tx) => unknown) => fn(tx) };
  const service = new RoomsService(prisma as never, { assertUser: vi.fn(), assertRoomCreate: vi.fn() } as never, homes as never, { add: vi.fn() } as never, 3, {} as never, {} as never, {} as never);
  if (draft.kind === 'RECT') await service.createRect('u1', draft.body as never);
  else await service.createPolygon('u1', draft.body as never);
  const data = create.mock.calls[0]![0].data;
  return RoomDocumentSchema.parse(data.document);
}

/** The draft body through the real global ValidationPipe settings (whitelist, forbidNonWhitelisted, implicit conversion). */
export async function bodyErrors(draft: RoomDraft): Promise<string[]> {
  const cls = draft.kind === 'RECT' ? CreateRectRoomDto : CreatePolygonRoomDto;
  const instance = plainToInstance(cls as new () => object, JSON.parse(JSON.stringify(draft.body)), { enableImplicitConversion: true });
  const errors = await validate(instance as object, { whitelist: true, forbidNonWhitelisted: true });
  return errors.map((e) => `${e.property}: ${Object.values(e.constraints ?? {}).join(', ')}`);
}
