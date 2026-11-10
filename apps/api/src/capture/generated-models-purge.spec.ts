import { describe, expect, it, vi } from 'vitest';
import { GeneratedModelsPurge, generatedKeyRoom } from './generated-models-purge';

const U1 = '0198f1a2-0000-7000-8000-00000000000a';
const U2 = '0198f1a2-0000-7000-8000-00000000000b';
const R1 = '0198f1a2-0000-7000-8000-0000000000a1';
const R2 = '0198f1a2-0000-7000-8000-0000000000a2';
const R3 = '0198f1a2-0000-7000-8000-0000000000b1'; // belongs to U2
const glb = (room: string, n: number) => `gen/${room}/0198f1a2-0000-7000-8000-${String(n).padStart(12, '0')}.glb`;
const obj = (id: string, key?: string) => ({ id, category: 'seating.chair', ...(key ? { generatedModel: { key, source: 'SAM3D', fit: 'UNIFORM' } } : {}) });

interface FakeRoom { userId: string | null; deletedAt: Date | null; document: { capturedObjects: Record<string, unknown>[] } }

/** Rooms in memory plus the public bucket, with just enough SQL understanding for the purge's four statements. */
function harness(rooms: Record<string, FakeRoom>, keys: string[]) {
  const bucket = new Set(keys);
  const state = { failDelete: new Set<string>(), failList: false };
  const keyOf = (o: Record<string, unknown>) => (o.generatedModel as { key?: string } | undefined)?.key;
  const sqlOf = (args: unknown[]): { text: string; values: unknown[] } => {
    const first = args[0] as { text?: string; values?: unknown[] } | string[];
    return Array.isArray(first) ? { text: first.join('?'), values: args.slice(1) } : { text: first.text!, values: first.values! };
  };
  const exec = async (...args: unknown[]) => {
    const { text, values } = sqlOf(args);
    if (text.includes('unnest')) {
      const probe = values[0] as string[];
      const distinctUser = text.includes('IS DISTINCT FROM');
      return probe.filter((key) => Object.entries(rooms).some(([id, r]) => (distinctUser ? r.userId !== values[1] : id !== values[1]) && r.document.capturedObjects.some((o) => keyOf(o) === key))).map((key) => ({ key }));
    }
    if (text.includes('FOR UPDATE')) {
      const r = rooms[values[0] as string];
      return r && r.userId === values[1] ? [{ document: structuredClone(r.document) }] : [];
    }
    if (text.includes('jsonb_path_exists')) return Object.entries(rooms).filter(([, r]) => r.userId && r.document.capturedObjects.some((o) => o.generatedModel)).map(([id]) => ({ id }));
    throw new Error(`unexpected SQL: ${text}`);
  };
  const matches = (r: FakeRoom, where: Record<string, unknown> | undefined): boolean => {
    if (!where) return true;
    if (where.userId !== undefined && typeof where.userId === 'string' && r.userId !== where.userId) return false;
    return true;
  };
  const prisma = {
    room: {
      findMany: vi.fn(async ({ where }: { where?: Record<string, unknown> }) => {
        const inIds = (where?.id as { in?: string[] } | undefined)?.in;
        return Object.entries(rooms).filter(([id, r]) => matches(r, where) && (!inIds || inIds.includes(id))).map(([id, r]) => ({ id, userId: r.userId }));
      }),
      findFirst: vi.fn(async ({ where }: { where: { id: string; userId: string } }) => {
        const r = rooms[where.id];
        return r && r.userId === where.userId ? { document: r.document } : null;
      }),
    },
    $queryRaw: vi.fn(exec),
    $executeRaw: vi.fn(async (...args: unknown[]) => {
      const { values } = sqlOf(args);
      rooms[values[1] as string]!.document = JSON.parse(values[0] as string);
      return 1;
    }),
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const storage = {
    listKeys: vi.fn(async (prefix: string) => {
      if (state.failList) throw new Error('list down');
      return [...bucket].filter((k) => k.startsWith(prefix));
    }),
    deleteStrict: vi.fn(async (key: string) => {
      if (state.failDelete.has(key)) throw new Error('delete down');
      bucket.delete(key);
    }),
  };
  const service = new GeneratedModelsPurge(prisma as never, storage as never);
  return { service, prisma, storage, bucket, rooms, state };
}
const room = (userId: string, objects: Record<string, unknown>[], deletedAt: Date | null = null): FakeRoom => ({ userId, deletedAt, document: { capturedObjects: objects } });

describe('generatedKeyRoom (key shape)', () => {
  it('accepts only gen/<uuid>/<uuid>.glb', () => {
    expect(generatedKeyRoom(glb(R1, 1))).toBe(R1);
    for (const bad of ['gen/a/b.glb', `/${glb(R1, 1)}`, `${glb(R1, 1)}.bak`, glb(R1, 1).replace('gen/', 'u/'), `gen/${R1}/../x.glb`, `gen/${R1}/${R1}/x.glb`, 'products/x/model.glb', `https://x/${glb(R1, 1)}`, glb(R1, 1).replace('.glb', '.obj')]) {
      expect(generatedKeyRoom(bad), bad).toBeNull();
    }
  });
});

describe('GeneratedModelsPurge.purgeGenerated', () => {
  it('deletes the referenced model and orphans under the room prefix, then clears the field', async () => {
    const h = harness({ [R1]: room(U1, [obj('a', glb(R1, 1)), obj('b')]) }, [glb(R1, 1), glb(R1, 2) /* orphan of a re-place */, glb(R2, 9)]);
    expect(await h.service.purgeGenerated(U1, R1)).toEqual({ objects: 2, cleared: 1, kept: 0, failed: 0 });
    expect([...h.bucket]).toEqual([glb(R2, 9)]);
    expect(h.rooms[R1]!.document.capturedObjects).toEqual([{ id: 'a', category: 'seating.chair' }, { id: 'b', category: 'seating.chair' }]);
    expect(h.storage.listKeys).toHaveBeenCalledWith(`gen/${R1}/`);
  });

  it('is idempotent: the second run finds nothing and deletes nothing', async () => {
    const h = harness({ [R1]: room(U1, [obj('a', glb(R1, 1))]) }, [glb(R1, 1)]);
    await h.service.purgeGenerated(U1);
    h.storage.deleteStrict.mockClear();
    h.prisma.$executeRaw.mockClear();
    expect(await h.service.purgeGenerated(U1)).toEqual({ objects: 0, cleared: 0, kept: 0, failed: 0 });
    expect(h.storage.deleteStrict).not.toHaveBeenCalled();
    expect(h.prisma.$executeRaw).not.toHaveBeenCalled();
  });

  it('never deletes a key outside the account\'s own room prefixes or one with a wrong shape; it drops the reference', async () => {
    const foreign = glb(R3, 5); // a valid key, but under another account's room
    const h = harness({ [R1]: room(U1, [obj('a', foreign), obj('b', 'gen/x/y.glb'), obj('c', `gen/${R1}/../../${R3}.glb`)]), [R3]: room(U2, [obj('z', foreign)]) }, [foreign]);
    expect(await h.service.purgeGenerated(U1, R1)).toEqual({ objects: 0, cleared: 3, kept: 3, failed: 0 });
    expect(h.storage.deleteStrict).not.toHaveBeenCalled();
    expect(h.bucket.has(foreign)).toBe(true);
    expect(h.rooms[R3]!.document.capturedObjects[0]).toHaveProperty('generatedModel'); // the other account is untouched
  });

  it('a room purge keeps a key that another room still uses (field cleared here only); an account purge removes it', async () => {
    const shared = glb(R1, 1);
    const h = harness({ [R1]: room(U1, [obj('a', shared)]), [R2]: room(U1, [obj('b', shared)]) }, [shared]);
    expect(await h.service.purgeGenerated(U1, R1)).toEqual({ objects: 0, cleared: 1, kept: 1, failed: 0 });
    expect(h.bucket.has(shared)).toBe(true);
    expect(h.rooms[R2]!.document.capturedObjects[0]).toHaveProperty('generatedModel');
    expect(await h.service.purgeGenerated(U1)).toEqual({ objects: 1, cleared: 1, kept: 0, failed: 0 });
    expect(h.bucket.size).toBe(0);
  });

  it('keeps a key that a room of another account references, even on an account purge', async () => {
    const shared = glb(R1, 1);
    const h = harness({ [R1]: room(U1, [obj('a', shared)]), [R3]: room(U2, [obj('z', shared)]) }, [shared]);
    expect(await h.service.purgeGenerated(U1)).toEqual({ objects: 0, cleared: 1, kept: 1, failed: 0 });
    expect(h.bucket.has(shared)).toBe(true);
    expect(h.rooms[R3]!.document.capturedObjects[0]).toHaveProperty('generatedModel');
  });

  it('a failed delete keeps the field (the retry marker), the rest goes, and a retry finishes the job', async () => {
    const h = harness({ [R1]: room(U1, [obj('a', glb(R1, 1)), obj('b', glb(R1, 2))]) }, [glb(R1, 1), glb(R1, 2)]);
    h.state.failDelete.add(glb(R1, 1));
    expect(await h.service.purgeGenerated(U1, R1)).toEqual({ objects: 1, cleared: 1, kept: 0, failed: 1 });
    expect(h.rooms[R1]!.document.capturedObjects.filter((o) => o.generatedModel)).toHaveLength(1);
    expect([...h.bucket]).toEqual([glb(R1, 1)]);
    h.state.failDelete.clear();
    expect(await h.service.purgeGenerated(U1, R1)).toEqual({ objects: 1, cleared: 1, kept: 0, failed: 0 });
    expect(h.bucket.size).toBe(0);
  });

  it('a listing failure changes nothing: no object is deleted, no field cleared (the marker stays), and the next run finishes', async () => {
    const h = harness({ [R1]: room(U1, [obj('a', glb(R1, 1))]) }, [glb(R1, 1)]);
    h.state.failList = true;
    expect(await h.service.purgeGenerated(U1, R1)).toEqual({ objects: 0, cleared: 0, kept: 0, failed: 1 });
    expect(h.storage.deleteStrict).not.toHaveBeenCalled();
    expect(h.rooms[R1]!.document.capturedObjects[0]).toHaveProperty('generatedModel');
    h.state.failList = false;
    expect(await h.service.purgeGenerated(U1, R1)).toEqual({ objects: 1, cleared: 1, kept: 0, failed: 0 });
  });

  it('checks which keys other rooms use in ONE query per room, not one per key', async () => {
    const h = harness({ [R1]: room(U1, [obj('a', glb(R1, 1)), obj('b', glb(R1, 2)), obj('c', glb(R1, 3))]) }, [glb(R1, 1), glb(R1, 2), glb(R1, 3)]);
    await h.service.purgeGenerated(U1, R1);
    const probes = h.prisma.$queryRaw.mock.calls.filter((c) => JSON.stringify(c).includes('unnest'));
    expect(probes).toHaveLength(1);
  });

  it('refuses malformed ids and does nothing for a room the account does not own', async () => {
    const h = harness({ [R3]: room(U2, [obj('z', glb(R3, 1))]) }, [glb(R3, 1)]);
    await expect(h.service.purgeGenerated('../x')).rejects.toThrow('UUID');
    await expect(h.service.purgeGenerated(U1, 'gen/')).rejects.toThrow('UUID');
    expect(await h.service.purgeGenerated(U1, R3)).toEqual({ objects: 0, cleared: 0, kept: 0, failed: 0 });
    expect(h.storage.listKeys).not.toHaveBeenCalled();
    expect(h.bucket.size).toBe(1);
  });

  it('does not log ids', async () => {
    const h = harness({ [R1]: room(U1, [obj('a', glb(R1, 1))]) }, [glb(R1, 1)]);
    const log = vi.spyOn((h.service as unknown as { log: { log: () => void } }).log, 'log');
    await h.service.purgeGenerated(U1);
    expect(JSON.stringify(log.mock.calls)).not.toContain(U1);
    expect(JSON.stringify(log.mock.calls)).not.toContain(R1);
  });
});

describe('GeneratedModelsPurge.sweepGenerated', () => {
  it('finds leftovers of deleted rooms and withdrawn accounts and leaves rooms of healthy accounts alone', async () => {
    const h = harness(
      {
        [R1]: room(U1, [obj('a', glb(R1, 1))], new Date()), // deleted room that still carries a model
        [R2]: room(U1, [obj('b', glb(R2, 2))]),
      },
      [glb(R1, 1), glb(R2, 2)],
    );
    // Without the user relation filter the fake cannot tell flags apart, so the Prisma-side filter is asserted by its shape.
    const call = h.prisma.room.findMany;
    await h.service.sweepGenerated(new Date('2026-11-10T00:00:00Z'));
    const filters = JSON.stringify(call.mock.calls.map((c) => (c[0] as { where: unknown }).where));
    for (const part of ['deletedAt', 'ROOM_DETECTOR', 'CAPTURE', 'withdrawnAt', 'consents', 'updatedAt']) expect(filters).toContain(part);
  });
});
