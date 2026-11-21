import { NotFoundException } from '@nestjs/common';
import { describe, expect, it, vi } from 'vitest';
import { HOME_BOXES_MAX, type HomeContents } from '@keyif/scene-engine';
import type { PrismaService } from '../prisma/prisma.service';
import { buildContents, contentsEtag, type ContentsRoomInput, type ContentsSpaceRow } from './homes.contents';
import { HomesService } from './homes.service';
import type { HomeContentsResponse } from './dto/home.response';

const sqlOf = (call: unknown[]) => (call[0] as TemplateStringsArray).join('?');
const square = [[0, 0], [8, 0], [8, 8], [0, 8]];

/** A stored captured object as the slim SQL returns it (the eleven fields). */
const stored = (id: string, over: Record<string, unknown> = {}) => ({
  id, category: 'seating.sofa', rawCategory: null, anchor: null, width: 1, depth: 0.5, height: 0.8,
  position: { x: 2, y: 0, z: 2 }, rotationY: 0, visible: true, colorHex: null, ...over,
});
const room = (spaceId: string, objects: unknown[], over: Partial<ContentsRoomInput> = {}): ContentsRoomInput => ({
  spaceId, objects, floorPolygon: square, ceilingHeight: 2.6, hasDesign: false, edits: [], itemIds: [], ...over,
});
const ids = (body: ReturnType<typeof buildContents>, spaceId: string) => body.rooms.find((r) => r.spaceId === spaceId)?.objects.map((o) => o.i);

describe('buildContents: the projection and the skip rules through the service shape', () => {
  it('slims objects to the wire shape (1 cm, 3 decimals, short keys) and drops stored nulls', () => {
    const body = buildContents('lvl', [room('s1', [stored('a', { width: 1.234, position: { x: 1.006, y: 0.004, z: 2.5 }, rotationY: 0.123456, colorHex: '#aabbcc' })])]);
    expect(body.levelId).toBe('lvl');
    expect(body.rooms).toEqual([{ spaceId: 's1', objects: [{ i: 'a', c: 'seating.sofa', x: 1.01, y: 0, z: 2.5, w: 1.23, d: 0.5, h: 0.8, r: 0.123, k: '#aabbcc' }] }]);
    expect(body.truncated).toBe(0);
  });

  it('ceiling, structure, opening and stair objects never leave the server and are counted', () => {
    const body = buildContents('lvl', [room('s1', [
      stored('keep'),
      stored('chandelier', { category: 'lighting.chandelier' }),
      stored('column', { category: 'structure.column' }),
      stored('stairs', { category: 'structure.stairs' }),
      stored('door', { category: 'openings.door' }),
      stored('window', { category: 'openings.window' }),
      stored('hidden', { visible: false }),
    ])]);
    expect(ids(body, 's1')).toEqual(['keep']);
    expect(body.skipped).toEqual({ hidden: 1, role: 4, ceiling: 1, size: 0, footprint: 0, outside: 0, aboveCeiling: 0 });
    expect(JSON.stringify(body)).not.toMatch(/chandelier|column|stairs|door|window/);
  });

  it('room rules run on the server: outside the polygon and above the ceiling are dropped, a tall box is clamped to the ceiling', () => {
    const body = buildContents('lvl', [room('s1', [
      stored('in', { height: 3.5 }),
      stored('far', { position: { x: 20, y: 0, z: 2 } }),
      stored('high', { position: { x: 2, y: 3, z: 2 } }),
    ])]);
    expect(body.rooms[0]!.objects.map((o) => [o.i, o.h])).toEqual([['in', 2.6]]);
    expect(body.skipped).toMatchObject({ outside: 1, aboveCeiling: 1 });
  });

  it('a malformed object or edit drops only itself (objects count under size)', () => {
    const body = buildContents('lvl', [room('s1', [stored('ok'), { id: 'bad', category: 'seating.sofa', width: -1 }, 'junk', stored('hide')], {
      hasDesign: true, edits: [{ capturedId: 'hide', hidden: true }, { nonsense: true }, 5], itemIds: [],
    })]);
    expect(ids(body, 's1')).toEqual(['ok']);
    expect(body.skipped).toMatchObject({ size: 2, hidden: 1 });
  });

  it('a malformed floor polygon turns the room rules off for that room, not the room', () => {
    const body = buildContents('lvl', [room('s1', [stored('far', { position: { x: 90, y: 0, z: 2 } })], { floorPolygon: 'nope' })]);
    expect(ids(body, 's1')).toEqual(['far']);
  });
});

describe('buildContents: the latest design edits', () => {
  const objects = [stored('a'), stored('b'), stored('c', { colorHex: '#111111' }), stored('d')];
  it('hidden and replaced objects are absent; colour and move edits apply', () => {
    const body = buildContents('lvl', [room('s1', objects, {
      hasDesign: true,
      itemIds: ['item-1'],
      edits: [
        { capturedId: 'a', hidden: true },
        { capturedId: 'b', replacedByItemId: 'item-1' },
        { capturedId: 'c', colorHex: '#ff0000' },
        { capturedId: 'd', move: { dx: 1, dz: 0.5, dRotationY: 0.25 } },
      ],
    })]);
    expect(ids(body, 's1')?.sort()).toEqual(['c', 'd']);
    const byId = Object.fromEntries(body.rooms[0]!.objects.map((o) => [o.i, o]));
    expect(byId.c!.k).toBe('#ff0000');
    expect([byId.d!.x, byId.d!.z, byId.d!.r]).toEqual([3, 2.5, 0.25]);
    expect(body.skipped.hidden).toBe(1);
  });
  it('a stale replacement (the item is gone) shows the scan object again', () => {
    const body = buildContents('lvl', [room('s1', [stored('b')], { hasDesign: true, itemIds: [], edits: [{ capturedId: 'b', replacedByItemId: 'gone' }] })]);
    expect(ids(body, 's1')).toEqual(['b']);
  });
  it('without a design the scan objects are shown as they are', () => {
    expect(ids(buildContents('lvl', [room('s1', objects)]), 's1')?.sort()).toEqual(['a', 'b', 'c', 'd']);
  });
});

describe('buildContents: the per-level cap', () => {
  /** Volume grows with n, so the biggest ones are the highest numbers. */
  const crowd = (spaceId: string, from: number, n: number) =>
    Array.from({ length: n }, (_, k) => stored(`o${String(from + k).padStart(4, '0')}`, { width: 0.2 + (from + k) * 0.01, depth: 0.4, height: 0.4, position: { x: 1 + ((from + k) % 5), y: 0, z: 1 + (Math.floor((from + k) / 5) % 5) } }));
  it('keeps the 400 largest of a level across rooms, counts the rest and keeps the order largest first', () => {
    const body = buildContents('lvl', [room('s1', crowd('s1', 0, 150)), room('s2', crowd('s2', 150, 150)), room('s3', crowd('s3', 300, 150))]);
    const kept = body.rooms.flatMap((r) => r.objects);
    expect(kept).toHaveLength(HOME_BOXES_MAX);
    expect(body.truncated).toBe(50);
    // The 50 smallest (o0000..o0049, all in s1) are the ones dropped.
    expect(kept.some((o) => o.i < 'o0050')).toBe(false);
    for (const r of body.rooms) {
      const volumes = r.objects.map((o) => o.w * o.d * o.h);
      expect([...volumes].sort((a, b) => b - a)).toEqual(volumes);
    }
  });
  it('rooms that lose every box are omitted; ties break by id', () => {
    const tie = (spaceId: string, id: string) => room(spaceId, [stored(id)]);
    const body = buildContents('lvl', [tie('s2', 'b'), tie('s1', 'a'), room('s3', [])], 1);
    expect(body.rooms).toEqual([{ spaceId: 's1', objects: [expect.objectContaining({ i: 'a' })] }]);
    expect(body.truncated).toBe(1);
  });
});

describe('contentsEtag', () => {
  const base: ContentsSpaceRow[] = [
    { spaceId: 's1', roomId: 'r1', roomUpdatedAt: '2026-11-15 10:00:00.123456', designId: 'd1', designVersion: 3, designUpdatedAt: '2026-11-15 10:05:00.5' },
    { spaceId: 's2', roomId: 'r2', roomUpdatedAt: '2026-11-15 10:01:00', designId: null, designVersion: null, designUpdatedAt: null },
  ];
  const tag = (rows: ContentsSpaceRow[] = base, home = 'h', level = 'l') => contentsEtag(home, level, rows);
  it('is a quoted 32-hex strong tag, stable for the same input and for any row order', () => {
    expect(tag()).toMatch(/^"[0-9a-f]{32}"$/);
    expect(tag()).toBe(tag([...base].reverse()));
  });
  it.each<[string, (rows: ContentsSpaceRow[]) => ContentsSpaceRow[]]>([
    ['a room updated_at (microseconds count)', (r) => [{ ...r[0]!, roomUpdatedAt: '2026-11-15 10:00:00.123457' }, r[1]!]],
    ['the latest design id', (r) => [{ ...r[0]!, designId: 'd2' }, r[1]!]],
    ['the design version', (r) => [{ ...r[0]!, designVersion: 4 }, r[1]!]],
    ['the design updated_at', (r) => [{ ...r[0]!, designUpdatedAt: '2026-11-15 10:05:01' }, r[1]!]],
    ['a design appearing', (r) => [r[0]!, { ...r[1]!, designId: 'd9', designVersion: 1, designUpdatedAt: '2026-11-15 10:09:00' }]],
    ['a design vanishing', (r) => [{ ...r[0]!, designId: null, designVersion: null, designUpdatedAt: null }, r[1]!]],
    ['a space leaving the level', (r) => [r[0]!]],
    ['a space coming to the level', (r) => [...r, { spaceId: 's3', roomId: 'r3', roomUpdatedAt: 'x', designId: null, designVersion: null, designUpdatedAt: null }]],
    ['a room replaced in a space', (r) => [{ ...r[0]!, roomId: 'r9' }, r[1]!]],
  ])('changes with %s', (_name, change) => {
    expect(tag(change(base))).not.toBe(tag());
  });
  it('changes with the home and the level', () => {
    expect(tag(base, 'h2')).not.toBe(tag());
    expect(tag(base, 'h', 'l2')).not.toBe(tag());
  });
  it('has no home.updatedAt input: the function takes none', () => {
    expect(contentsEtag.length).toBe(3);
  });
});

describe('response size', () => {
  it('a room of 20 objects: measured bytes of the JSON body', () => {
    const objects = Array.from({ length: 20 }, (_, n) => stored(`0198c1d2-7a3b-7c4d-8e5f-${String(n).padStart(12, '0')}`, {
      category: ['seating.sofa', 'tables.dining', 'storage.wardrobe', 'beds.bed'][n % 4],
      width: 0.6 + n * 0.05, depth: 0.5 + n * 0.03, height: 0.7 + n * 0.04,
      position: { x: 0.5 + (n % 6) * 1.1, y: 0, z: 0.7 + Math.floor(n / 6) * 1.7 }, rotationY: n * 0.157,
      ...(n % 5 === 0 ? { colorHex: '#8b98a9' } : {}),
    }));
    const body = buildContents('0198c1d2-7a3b-7c4d-8e5f-aaaaaaaaaaaa', [room('0198c1d2-7a3b-7c4d-8e5f-bbbbbbbbbbbb', objects)]);
    expect(body.rooms[0]!.objects).toHaveLength(20);
    const bytes = Buffer.byteLength(JSON.stringify(body));
    console.log(`P3-3e-3 S2 size: 20 objects in one room = ${bytes} bytes`);
    expect(bytes).toBeLessThan(20 * 175 + 400);
  });
  it('the body is assignable to the engine HomeContents and the DTO to the body (compile-time)', () => {
    const x: HomeContents = buildContents('l', []);
    const y: HomeContentsResponse = { ...buildContents('l', []), skipped: { hidden: 0, role: 0, ceiling: 0, size: 0, footprint: 0, outside: 0, aboveCeiling: 0 } };
    expect([x.rooms.length, y.rooms.length]).toEqual([0, 0]);
  });
});

describe('HomesService.contents', () => {
  const spaceRow = (n: number, over: Record<string, unknown> = {}) => ({
    space_id: `s${n}`, room_id: `r${n}`, room_updated_at: '2026-11-15 10:00:00.1', design_id: null, design_version: null, design_updated_at: null, ...over,
  });
  function setup(opts: { home?: unknown; level?: unknown; spaces?: unknown[]; rooms?: unknown[]; designs?: unknown[] } = {}) {
    const queue: unknown[][] = [opts.spaces ?? [spaceRow(1)], opts.rooms ?? [], opts.designs ?? []];
    const prisma = {
      home: { findFirst: vi.fn(async () => ('home' in opts ? opts.home : { id: 'h' })) },
      homeLevel: { findFirst: vi.fn(async () => ('level' in opts ? opts.level : { id: 'l' })) },
      $queryRaw: vi.fn(async () => queue.shift() ?? []),
    };
    return { service: new HomesService(prisma as unknown as PrismaService), prisma };
  }
  const allSql = (p: { $queryRaw: { mock: { calls: unknown[][] } } }) => p.$queryRaw.mock.calls.map(sqlOf);

  it('404 for a foreign or unknown home, and for a level that is not this home’s; no query follows', async () => {
    const a = setup({ home: null });
    await expect(a.service.contents('u', 'h', 'l')).rejects.toBeInstanceOf(NotFoundException);
    expect(a.prisma.home.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: expect.objectContaining({ id: 'h', userId: 'u', deletedAt: null }) }));
    expect(a.prisma.$queryRaw).not.toHaveBeenCalled();
    const b = setup({ level: null });
    await expect(b.service.contents('u', 'h', 'nope')).rejects.toBeInstanceOf(NotFoundException);
    expect(b.prisma.homeLevel.findFirst).toHaveBeenCalledWith(expect.objectContaining({ where: { id: 'nope', homeId: 'h' } }));
    expect(b.prisma.$queryRaw).not.toHaveBeenCalled();
  });

  it('the light query reads neither document nor scene, filters by the caller, the level and placed spaces, and picks the newest live design', async () => {
    const { service, prisma } = setup();
    await service.contents('u', 'h', 'l');
    const light = allSql(prisma)[0]!;
    expect(light).not.toMatch(/document|scene/);
    expect(light).toMatch(/s\.placed/);
    expect(light).toMatch(/r\.deleted_at IS NULL/);
    expect(light).toMatch(/d\.deleted_at IS NULL/);
    expect(light).toMatch(/d\.user_id = \?/);
    expect(light).toMatch(/ORDER BY d\.updated_at DESC, d\.id DESC LIMIT 1/);
    expect(light).toMatch(/updated_at::text/);
    expect(light).not.toMatch(/home_updated|homes/);
    expect((prisma.$queryRaw.mock.calls[0] as unknown[]).slice(1)).toEqual(['u', 'h', 'l']);
  });

  it('a matching If-None-Match answers 304 after the light query only: no object is read', async () => {
    const first = setup();
    const ok = await first.service.contents('u', 'h', 'l');
    expect(ok.status).toBe(200);
    expect(first.prisma.$queryRaw).toHaveBeenCalledTimes(2);
    const second = setup();
    const again = await second.service.contents('u', 'h', 'l', `W/${ok.etag}`);
    expect(again).toEqual({ status: 304, etag: ok.etag });
    expect(second.prisma.$queryRaw).toHaveBeenCalledTimes(1);
    const third = setup({ spaces: [spaceRow(1, { room_updated_at: '2026-11-15 10:00:00.2' })] });
    expect((await third.service.contents('u', 'h', 'l', ok.etag)).status).toBe(200);
  });

  it('the heavy read is slim: eleven object fields, no generatedModel/textureUrl, capturedEdits and item ids only, by the ids of the light read', async () => {
    const { service, prisma } = setup({
      spaces: [spaceRow(1, { design_id: 'd1', design_version: 2, design_updated_at: '2026-11-15 10:05:00' }), spaceRow(2)],
      rooms: [
        { id: 'r1', floor_polygon: square, ceiling_height: 2.6, objects: [stored('a'), stored('b')] },
        { id: 'r2', floor_polygon: square, ceiling_height: 2.6, objects: [stored('c', { category: 'structure.stairs' })] },
      ],
      designs: [{ id: 'd1', edits: [{ capturedId: 'a', hidden: true }], item_ids: [] }],
    });
    const out = await service.contents('u', 'h', 'l');
    const [, heavyRooms, heavyDesigns] = allSql(prisma);
    for (const field of ['id', 'category', 'rawCategory', 'anchor', 'width', 'depth', 'height', 'position', 'rotationY', 'visible', 'colorHex'])
      expect(heavyRooms).toContain(`'${field}'`);
    expect(heavyRooms).not.toMatch(/generatedModel|textureUrl|'source'|userCorrected/);
    expect(heavyRooms).toMatch(/jsonb_typeof\(t\.o\) = 'object'/);
    expect(heavyRooms).toContain('jsonb_strip_nulls(jsonb_build_object(');
    expect(heavyRooms).toMatch(/r\.floor_polygon, r\.ceiling_height/);
    expect(heavyDesigns).toContain("d.scene->'capturedEdits'");
    expect(heavyDesigns).toMatch(/it->'id'/);
    expect(heavyDesigns).not.toMatch(/d\.scene AS|SELECT d\.scene\b|SELECT \*/);
    expect((prisma.$queryRaw.mock.calls[1] as unknown[]).slice(1)[1]).toEqual(['r1', 'r2']);
    expect((prisma.$queryRaw.mock.calls[2] as unknown[]).slice(1)[0]).toEqual(['d1']);
    if (out.status !== 200) throw new Error('expected 200');
    expect(out.body.rooms).toEqual([{ spaceId: 's1', objects: [expect.objectContaining({ i: 'b' })] }]);
    expect(out.body.skipped).toMatchObject({ hidden: 1, role: 1 });
  });

  it('no design anywhere: the design query is never issued; an empty level answers an empty body without touching a room', async () => {
    const a = setup({ rooms: [{ id: 'r1', floor_polygon: square, ceiling_height: 2.6, objects: [stored('a')] }] });
    await a.service.contents('u', 'h', 'l');
    expect(a.prisma.$queryRaw).toHaveBeenCalledTimes(2);
    const b = setup({ spaces: [] });
    const out = await b.service.contents('u', 'h', 'l');
    expect(out).toMatchObject({ status: 200, body: { levelId: 'l', truncated: 0, rooms: [] } });
    expect(b.prisma.$queryRaw).toHaveBeenCalledTimes(1);
  });
});
