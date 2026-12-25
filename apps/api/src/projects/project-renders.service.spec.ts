import { HttpException } from '@nestjs/common';
import { plainToInstance } from 'class-transformer';
import { validateSync } from 'class-validator';
import sharp from 'sharp';
import { afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { STRICT_VALIDATION_OPTIONS } from '../common/validation-options';
import { photoQueue } from './image-step';
import { kindsAllowing } from './pending-file-deletions';
import { PendingFileDeletionsService } from './pending-file-deletions.service';
import { presentationPrefix } from './presentation.views';
import { UploadProjectRenderDto } from './project-renders.dto';
import { MAX_PROJECT_RENDERS, ProjectRendersService } from './project-renders.service';

/** docs/tasks/pro/PRO-V1-7b-batch-render.md section 4: the order of the checks, and what a race or a lost answer leaves behind. */
const D = '0a8f3f0e-6a0b-7c1d-8e2f-0000000000aa';
const B = '0a8f3f0e-6a0b-4c1d-8e2f-0000000000bb';
const dto = { designId: D, batchId: B, position: 0, name: 'Pencereden' };
const row = (over: Record<string, unknown> = {}) => ({
  id: 'r', projectId: 'p', designId: D, designName: 'Tasarım', batchId: B, position: 0, name: 'Eski', width: 1, height: 1, bytes: 2,
  imageKey: 'k.webp', thumbKey: 'k-s.webp', createdAt: new Date(0), ...over,
});

const run = photoQueue.run.bind(photoQueue);
let jpeg: Buffer;
beforeAll(async () => { jpeg = await sharp({ create: { width: 3000, height: 1500, channels: 3, background: '#a08060' } }).jpeg().toBuffer(); });
afterEach(() => vi.restoreAllMocks());

/** `found`: the key's row at each question, first before the decode, then under the lock. */
function setup({ flag = true, found = [], count = [0, 0], project = true, design = true, insert }: {
  flag?: boolean; found?: unknown[]; count?: number[]; project?: boolean; design?: boolean; insert?: () => Promise<unknown>;
} = {}) {
  const said: string[] = [];
  const stored = new Map<string, Buffer>();
  const recorded: unknown[] = [];
  const storage = {
    put: vi.fn(async (key: string, body: Buffer) => { stored.set(key, body); return `https://cdn/${key}`; }),
    deleteStrict: vi.fn(async (key: string) => { stored.delete(key); }),
    publicUrlFor: (key: string) => `https://cdn/${key}`,
  };
  const next = <T>(list: T[], or: T) => list.shift() ?? or;
  const create = vi.fn(async ({ data }: { data: Record<string, unknown> }) => (insert ? insert() : row(data)));
  const prisma = {
    project: { count: vi.fn(async () => { said.push('project'); return project ? 1 : 0; }) },
    design: { findFirst: vi.fn(async () => { said.push('design'); return design ? { name: 'Tasarım' } : null; }) },
    projectRender: {
      findUnique: vi.fn(async () => { said.push('key'); return next(found, null); }),
      count: vi.fn(async () => { said.push('limit'); return next(count, 0); }),
      create,
    },
    $queryRaw: vi.fn(async () => { said.push('lock'); return project ? [{ id: 'p' }] : []; }),
    $executeRaw: vi.fn(async (_sql: unknown, rows: { values: unknown[] }) => { recorded.push(...rows.values.filter((v) => v !== 'PUBLIC')); return 1; }),
    $transaction: vi.fn(async (fn: (tx: unknown) => unknown) => fn(prisma)),
  };
  vi.spyOn(photoQueue, 'run').mockImplementation((owner, job) => { said.push('decode'); return run(owner, job); });
  const service = new ProjectRendersService(
    prisma as never,
    { assertUser: vi.fn(async () => void said.push('plan')) } as never,
    { get: () => { said.push('flag'); return flag; } } as never,
    storage as never,
    new PendingFileDeletionsService(prisma as never, storage as never, {} as never),
  );
  const store = (buffer: Buffer | undefined = jpeg, over = {}) => service.store('u', 'p', { ...dto, ...over }, buffer && ({ buffer } as Express.Multer.File));
  return { service, said, stored, recorded, storage, create, store };
}
const refusal = async (promise: Promise<unknown>) => {
  const error = await promise.then(() => { throw new Error('no refusal'); }, (e: unknown) => e);
  if (!(error instanceof HttpException)) throw error;
  return [error.getStatus(), (error.getResponse() as { code: string }).code];
};

describe('the checks before the body is read', () => {
  it('flag, then plan, then project', async () => {
    const off = setup({ flag: false });
    expect(await refusal(off.service.assertMayUpload('u', 'p'))).toEqual([422, 'FEATURE_DISABLED']);
    expect(off.said).toEqual(['flag']);
    const foreign = setup({ project: false });
    expect(await refusal(foreign.service.assertMayUpload('u', 'p'))).toEqual([404, 'NOT_FOUND']);
    expect(foreign.said).toEqual(['flag', 'plan', 'project']);
  });
});

describe('storing a render', () => {
  it('asks for the design, the key and the limit before the decode, and for the key and the limit again under the lock', async () => {
    const s = setup();
    const view = await s.store();
    expect(s.said).toEqual(['design', 'key', 'limit', 'decode', 'lock', 'key', 'limit']);
    expect(view).toMatchObject({ designId: D, designName: 'Tasarım', batchId: B, position: 0, name: 'Pencereden', width: 2400, height: 1200 });
    const [image, thumb] = [...s.stored.keys()] as [string, string];
    expect(image).toMatch(new RegExp(`^${presentationPrefix('u', 'p')}renders/[0-9a-f-]{36}\\.webp$`));
    expect(thumb).toBe(image.replace(/\.webp$/, '-s.webp'));
    for (const key of [image, thumb]) expect(kindsAllowing('PUBLIC', key)).toHaveLength(1); // a deletion can record both
    expect([view.url, view.thumbUrl]).toEqual([`https://cdn/${image}`, `https://cdn/${thumb}`]);
    const small = await sharp(s.stored.get(thumb)!).metadata();
    expect([small.format, small.width, small.height]).toEqual(['webp', 480, 240]);
    expect(s.create.mock.calls[0]![0].data.bytes).toBe(s.stored.get(image)!.length + s.stored.get(thumb)!.length);
    for (const call of s.storage.put.mock.calls as unknown[][]) expect(call.slice(2)).toEqual(['image/webp', 'public, max-age=86400']);
  });

  it('a key that is stored already is answered with its row, without a decode', async () => {
    const s = setup({ found: [row()], count: [MAX_PROJECT_RENDERS] }); // also in a full project
    expect(await s.store()).toMatchObject({ id: 'r', name: 'Eski', url: 'https://cdn/k.webp', thumbUrl: 'https://cdn/k-s.webp' });
    expect(s.said).toEqual(['design', 'key']);
    expect(s.storage.put).not.toHaveBeenCalled();
  });

  it('a design that is not one of the project, a full project and a missing file are refused without a decode', async () => {
    for (const [s, file, answer] of [
      [setup({ design: false }), jpeg, [404, 'NOT_FOUND']],
      [setup({ count: [MAX_PROJECT_RENDERS] }), jpeg, [409, 'RENDER_LIMIT']],
      [setup(), null, [400, 'INVALID_IMAGE']],
    ] as const) {
      expect(await refusal(file ? s.store(file) : s.service.store('u', 'p', dto, undefined))).toEqual(answer);
      expect(s.said).not.toContain('decode');
    }
  });

  it('only a JPEG by content of at most 10 megapixels is taken; nothing is stored for another file', async () => {
    const canvas = (width: number, height: number) => sharp({ create: { width, height, channels: 3, background: '#a08060' } });
    for (const file of [
      await canvas(20, 20).png().toBuffer(), await canvas(20, 20).webp().toBuffer(), Buffer.from('<svg xmlns="http://www.w3.org/2000/svg"/>'),
      await canvas(4000, 2501).jpeg().toBuffer(),
      await canvas(4000, 2600).png({ progressive: true }).toBuffer(), // never PHOTO_TOO_COMPLEX: that answer is about a PNG
    ]) {
      const s = setup();
      expect(await refusal(s.store(file))).toEqual([400, 'INVALID_IMAGE']);
      expect(s.storage.put).not.toHaveBeenCalled();
    }
    await expect(setup().store(await canvas(4000, 2500).jpeg().toBuffer())).resolves.toMatchObject({ width: 2400, height: 1500 });
  });

  it('two uploads of one key at once: the second one answers with the row of the first and leaves no file', async () => {
    const s = setup({ found: [null, row()], count: [0, MAX_PROJECT_RENDERS] });
    expect(await s.store()).toMatchObject({ id: 'r', name: 'Eski' });
    expect([s.create.mock.calls.length, s.stored.size, s.recorded]).toEqual([0, 0, []]);
  });

  it('a project that is full or gone when the row is written: refused, and no file stays', async () => {
    const full = setup({ count: [0, MAX_PROJECT_RENDERS] });
    expect(await refusal(full.store())).toEqual([409, 'RENDER_LIMIT']);
    const gone = setup({ project: false });
    expect(await refusal(gone.store())).toEqual([404, 'NOT_FOUND']);
    for (const s of [full, gone]) expect([s.create.mock.calls.length, s.stored.size]).toEqual([0, 0]);
  });

  it('a lost answer of the insert deletes nothing: both files are recorded, for the job to ask', async () => {
    const s = setup({ insert: () => Promise.reject(new Error('connection lost')) });
    await expect(s.store()).rejects.toThrow('connection lost');
    expect(s.storage.deleteStrict).not.toHaveBeenCalled();
    expect(s.recorded.sort()).toEqual([...s.stored.keys()].sort());
    expect(s.recorded).toHaveLength(2);
  });

  it('answers PHOTO_BUSY when the line is full', async () => {
    const s = setup();
    let open!: () => void;
    const wait = new Promise<void>((r) => { open = r; });
    const busy = [1, 2].map(() => photoQueue.run('u', () => wait));
    expect(await refusal(s.store())).toEqual([429, 'PHOTO_BUSY']);
    open();
    await Promise.all(busy);
  });
});

describe('the form of an upload', () => {
  const check = (over: Record<string, unknown>) => {
    const value = plainToInstance(UploadProjectRenderDto, { designId: D, batchId: B, position: '3', name: ' Kapı\u0007dan ', ...over }, STRICT_VALIDATION_OPTIONS.transformOptions);
    return { value, errors: validateSync(value, STRICT_VALIDATION_OPTIONS).map((e) => e.property) };
  };
  it('takes the four text fields; a control character in a camera name becomes a space', () => {
    const { value, errors } = check({});
    expect(errors).toEqual([]);
    expect(value).toMatchObject({ designId: D, batchId: B, position: 3, name: 'Kapı dan' });
    expect(check({ position: '19', name: 'ş'.repeat(60) }).errors).toEqual([]);
  });
  it.each([
    ['position', { position: '20' }], ['position', { position: '' }], ['position', { position: '-1' }], ['position', { position: '1.5' }], ['position', { position: '1e1' }],
    ['position', { position: ['1', '2'] }], ['position', { position: undefined }], ['name', { name: '  ' }], ['name', { name: 'x'.repeat(61) }], ['name', { name: undefined }],
    ['name', { name: ['a', 'b'] }], ['designId', { designId: 'x' }], ['batchId', { batchId: undefined }], ['projectId', { projectId: 'p' }],
  ])('refuses %s: %j', (field, over) => {
    expect(check(over).errors).toEqual([field]);
  });
});
