import { describe, expect, it, vi } from 'vitest';
import { emptyScene } from '@keyif/scene-schema';
import { DesignsService } from './designs.service';

function makeHeavyScene(roomId: string, itemCount: number) {
  return {
    ...emptyScene(roomId),
    items: Array.from({ length: itemCount }, (_, i) => ({
      id: `00000000-0000-4000-8000-${String(i + 1).padStart(12, '0')}`,
      productId: '00000000-0000-4000-8000-000000000001',
      assetVersion: 1,
      anchor: 'FLOOR' as const,
      position: { x: 1 + (i % 5) * 0.5, y: 0, z: 1 + Math.floor(i / 5) * 0.5 },
      rotationY: 0,
    })),
  };
}

describe('DesignsService.listMine response size & shape (Prod-A9)', () => {
  it('omits scene from list items, selects without scene, and stays well under 1 MB for 100 designs', async () => {
    const heavyScene = makeHeavyScene('room-1', 120);
    const rows = Array.from({ length: 100 }, (_, i) => ({
      id: `design-${i}`,
      userId: 'user-1',
      roomId: `room-${i % 10}`,
      homeId: 'home-1',
      homeDesignId: null,
      name: `Design ${i}`,
      version: 3,
      itemCount: 120,
      thumbnailUrl: null,
      scene: heavyScene,
      createdAt: new Date('2026-10-01T00:00:00Z'),
      updatedAt: new Date('2026-10-02T00:00:00Z'),
    }));

    const findMany = vi.fn().mockImplementation(async (args?: { select?: Record<string, boolean> }) => {
      if (args?.select) {
        return rows.map((row) => {
          const picked: Record<string, unknown> = {};
          for (const [k, v] of Object.entries(args.select!)) {
            if (v) picked[k] = row[k as keyof typeof row];
          }
          return picked;
        });
      }
      return rows;
    });

    const prisma = { design: { findMany } } as unknown as ConstructorParameters<typeof DesignsService>[0];
    const service = new DesignsService(
      prisma,
      {} as never,
      {} as never,
      {} as never,
      {} as never,
    );

    const list = await service.listMine('user-1');
    expect(list).toHaveLength(100);
    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        select: expect.objectContaining({
          id: true,
          roomId: true,
          homeId: true,
          homeDesignId: true,
          name: true,
          version: true,
          itemCount: true,
          thumbnailUrl: true,
          createdAt: true,
          updatedAt: true,
        }),
      }),
    );
    const selectArg = findMany.mock.calls[0]?.[0]?.select as Record<string, unknown> | undefined;
    expect(selectArg?.scene).toBeUndefined();
    expect(list[0]).not.toHaveProperty('scene');
    expect(list[0]).toMatchObject({
      id: 'design-0',
      roomId: 'room-0',
      homeId: 'home-1',
      homeDesignId: null,
      name: 'Design 0',
      version: 3,
      itemCount: 120,
      thumbnailUrl: null,
    });

    const bytes = Buffer.byteLength(JSON.stringify(list));
    expect(bytes).toBeLessThan(100 * 1024);
  });
});
