import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, expect, it, vi } from 'vitest';
import { seedRoomTemplates } from './roomTemplates';

let dir: string | undefined;
afterEach(() => {
  if (dir) rmSync(dir, { recursive: true, force: true });
  dir = undefined;
});

it('never writes wall ids into a template (CV3-01a: each room copy mints its own)', async () => {
  dir = mkdtempSync(path.join(tmpdir(), 'room-templates-'));
  writeFileSync(path.join(dir, 'index.json'), JSON.stringify([{ key: 'tri', name: 'Tri', file: 'tri.json' }]));
  writeFileSync(
    path.join(dir, 'tri.json'),
    JSON.stringify({
      schemaVersion: 1,
      source: 'TEMPLATE',
      originClass: 'C',
      floorPolygon: [
        [0, 0],
        [4, 0],
        [0, 3],
      ],
      ceilingHeight: 2.7,
      walls: [{ id: 'a' }, { id: 'b' }, { id: 'c' }],
    }),
  );
  const prisma = {
    room: { findUnique: vi.fn().mockResolvedValue(null), upsert: vi.fn().mockResolvedValue({ id: 'template' }) },
    roomOpening: { deleteMany: vi.fn(), createMany: vi.fn() },
  };
  await seedRoomTemplates(prisma as never, dir);
  const { create, update } = prisma.room.upsert.mock.calls[0]![0];
  expect(create.document).not.toHaveProperty('walls');
  expect(update.document).not.toHaveProperty('walls');
});
