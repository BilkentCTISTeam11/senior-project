import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { HttpException } from '@nestjs/common';
import sharp from 'sharp';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { photoQueue } from './image-step';
import { PendingFileDeletionsService } from './pending-file-deletions.service';
import { PresentationsService } from './presentations.service';

/** docs/tasks/pro/PRO-PRESENTATION-IMAGE-STEP.md: the renders of a publish go through the shared image step. */
const META = JSON.stringify({ homeDesignId: '0a8f3f0e-6a0b-4c1d-8e2f-0000000000aa', title: 'Sunum' });
const folder = mkdtempSync(join(tmpdir(), 'renders-spec-'));
afterAll(() => rmSync(folder, { recursive: true }));
let files = 0;
/** An upload as `PresentationUploads` leaves it: a file under a name of its own. */
const render = (buffer: Buffer, mimetype = 'image/png') => {
  const path = join(folder, String(files++));
  writeFileSync(path, buffer);
  return { path, mimetype, size: buffer.length } as Express.Multer.File;
};
const image = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#a08060' } });

function setup() {
  const stored = new Map<string, Buffer>();
  const storage = {
    put: vi.fn(async (key: string, body: Buffer) => { stored.set(key, body); return `https://cdn/${key}`; }),
    deleteStrict: vi.fn(async (key: string) => { stored.delete(key); }),
  };
  const create = vi.fn(async ({ data }: { data: { snapshot: unknown } }) =>
    ({ version: 1, title: 'Sunum', note: null, snapshot: data.snapshot, publishedAt: new Date(0), lastResponseAt: null, designerSeenAt: null }));
  const cost = { currency: 'TRY', total: 0, rooms: [] };
  const prisma = {
    project: { findFirst: vi.fn(async () => ({ id: 'p' })), update: vi.fn() },
    homeDesign: { findFirst: vi.fn(async () => ({ id: 'set', name: 'Set', home: { name: 'Ev', spaces: [] } })) },
    projectPresentation: { count: vi.fn(async () => 0), aggregate: vi.fn(async () => ({ _count: 0, _max: { version: null } })), create },
    room: { findMany: vi.fn(async () => []) },
    productImage: { findMany: vi.fn(async () => []) },
    $queryRaw: vi.fn(async () => [{ id: 'p' }]),
    $executeRaw: vi.fn(async () => 1),
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  const service = new PresentationsService(prisma as never, { assertUser: vi.fn() } as never, { cost: vi.fn(async () => cost) } as never, storage as never, {} as never, {} as never, new PendingFileDeletionsService(prisma as never, storage as never));
  const publish = (renders: Express.Multer.File[], user = 'u') => service.publish(user, 'p', META, { renders });
  /** The refusal of a publish: nothing may be stored and no version made. */
  const refused = async (renders: Express.Multer.File[], user?: string) => {
    const error = await publish(renders, user).then(() => { throw new Error('published'); }, (e: unknown) => e);
    if (!(error instanceof HttpException)) throw error;
    expect(storage.put).not.toHaveBeenCalled();
    expect(create).not.toHaveBeenCalled();
    const { code, index } = error.getResponse() as { code: string; index?: number };
    return [error.getStatus(), code, index];
  };
  return { stored, publish, refused };
}

describe('the renders of a publish', () => {
  let good: Buffer;
  let complex: Buffer;
  beforeAll(async () => {
    good = await image(60, 30).png().toBuffer();
    complex = await image(4000, 2600).png({ progressive: true }).toBuffer();
  });

  it('takes JPEG, PNG and WebP by content, whatever type the browser names, and stores their size after the EXIF turn', async () => {
    const s = setup();
    const turned = await image(3200, 1600).withMetadata({ orientation: 6 }).jpeg().toBuffer();
    const view = await s.publish([render(turned, 'application/octet-stream'), render(good, 'image/gif'), render(await image(40, 20).webp().toBuffer(), '')]);
    expect(view.renders.map((r) => [r.width, r.height])).toEqual([[1200, 2400], [60, 30], [40, 20]]);
    for (const r of view.renders) {
      const meta = await sharp(s.stored.get(r.url.slice('https://cdn/'.length))!).metadata();
      expect([meta.format, meta.width, meta.height, meta.exif]).toEqual(['webp', r.width, r.height, undefined]);
    }
  });

  it('names the first refused file by its place, and stores nothing', async () => {
    const gif = await image(20, 20).gif().toBuffer();
    const huge = await sharp({ create: { width: 7000, height: 6000, channels: 3, background: '#fff' }, limitInputPixels: false }).png({ compressionLevel: 9 }).toBuffer();
    expect(await setup().refused([render(good), render(gif), render(complex)])).toEqual([400, 'INVALID_IMAGE', 1]);
    expect(await setup().refused([render(good), render(good), render(huge), render(good)])).toEqual([400, 'INVALID_IMAGE', 2]);
    expect(await setup().refused([render(complex), render(gif)])).toEqual([400, 'PHOTO_TOO_COMPLEX', 0]);
    expect(await setup().refused([render(Buffer.from('not an image'), 'image/png')])).toEqual([400, 'INVALID_IMAGE', 0]);
  });

  it('answers 429 before the first image while one publish prepares its images and two wait; a publish without renders needs no place', async () => {
    let open!: () => void;
    const wait = new Promise<void>((r) => { open = r; });
    const busy = ['a', 'b', 'c'].map((owner) => photoQueue.batch(owner, () => wait));
    const decode = vi.spyOn(Object.getPrototypeOf(sharp(good)) as { metadata: () => unknown }, 'metadata');
    const s = setup();
    expect(await s.refused([render(good)])).toEqual([429, 'PHOTO_BUSY', undefined]);
    expect(decode).not.toHaveBeenCalled();
    decode.mockRestore();
    await expect(s.publish([])).resolves.toMatchObject({ version: 1, renders: [] });
    open();
    await Promise.all(busy);
    await expect(s.publish([render(good)])).resolves.toMatchObject({ version: 1, renders: [{ width: 60, height: 30 }] });
  });

  it('two publishes at once: the second waits, and its images follow those of the first', async () => {
    const order: string[] = [];
    const s = [setup(), setup()];
    const wide = await Promise.all([1, 2, 3].map((n) => image(100, n * 10).png().toBuffer()));
    const views = await Promise.all(s.map(async (x, i) => {
      const view = await x.publish(wide.map((b) => render(b)), `user${i}`);
      order.push(`user${i}`);
      return view;
    }));
    expect(order).toEqual(['user0', 'user1']);
    for (const view of views) expect(view.renders.map((r) => r.height)).toEqual([10, 20, 30]);
  });

  it('a user has two places; they come back after a success and after a refusal', async () => {
    const s = setup();
    const answers = await Promise.allSettled([s.publish([render(good)]), s.publish([render(good)]), s.publish([render(good)])]);
    expect(answers.map((a) => a.status)).toEqual(['fulfilled', 'fulfilled', 'rejected']);
    for (let i = 0; i < 3; i++) expect(await setup().refused([render(Buffer.alloc(0))])).toEqual([400, 'INVALID_IMAGE', 0]);
    await expect(s.publish([render(good)])).resolves.toMatchObject({ version: 1 });
  });
});
