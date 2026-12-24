import { describe, expect, it, vi } from 'vitest';
import { FileBucket } from '../generated/prisma/client';
import { addPendingFileDeletions, FILE_KINDS, kindsAllowing } from './pending-file-deletions';
import { presentationPrefix } from './presentation.views';

const USER = '0198f1a2-0000-7000-8000-000000000001';
const PROJECT = '0198f1a2-0000-7000-8000-0000000000aa';
const ID = '3f0c5a52-6f0e-4b7e-9d0a-1f1c1d2e3f40';
const folder = presentationPrefix(USER, PROJECT);

const allowed = [
  folder,
  `${folder}${ID}/render-12.webp`,
  `${folder}${ID}/plan-8.svg`,
  `${folder}${ID}/product-3.webp`,
  `${folder}product-photos/${ID}.webp`,
  `${folder}renders/${ID}.webp`,
  `${folder}renders/${ID}-s.webp`,
];
const refused: [string, string][] = [
  ['nothing', ''],
  ['the whole bucket', '/'],
  ['all presentations', 'presentations/'],
  ["an account's whole folder", presentationPrefix(USER)],
  ['an account folder with an empty project tag', `${presentationPrefix(USER)}/`],
  ['an empty account tag', `presentations//${folder.split('/')[2]}/`],
  ['a project folder without its slash', folder.slice(0, -1)],
  ['a folder inside the project folder', `${folder}${ID}/`],
  ['a prefix', `x${folder}`],
  ['a leading slash', `/${folder}`],
  ['a suffix', `${folder}${ID}/render-1.webp.bak`],
  ['a query', `${folder}${ID}/render-1.webp?x=1`],
  ['a line break at the end', `${folder}${ID}/render-1.webp\n`],
  ['a line break after a folder', `${folder}\n`],
  ['a second line', `other/file.bin\n${folder}`],
  ['a parent folder', `${folder}../render-1.webp`],
  ['another ending', `${folder}${ID}/render-1.png`],
  ['a file directly in the project folder', `${folder}render-1.webp`],
  ['a deeper file', `${folder}${ID}/a/render-1.webp`],
  ['a short tag', `presentations/abc/${folder.split('/')[2]}/`],
  ['a file of another kind', `products/${ID}/images/a.webp`],
  ['a full address', `https://cdn.example.test/${folder}${ID}/render-1.webp`],
];

describe('the allow-list of pending file deletions', () => {
  it.each(allowed)('allows %s in the public bucket only', (target) => {
    expect(kindsAllowing(FileBucket.PUBLIC, target)).toHaveLength(1);
    expect(kindsAllowing(FileBucket.PRIVATE, target)).toEqual([]);
  });

  it.each(refused)('refuses %s', (_what, target) => {
    for (const bucket of Object.values(FileBucket)) expect(kindsAllowing(bucket, target)).toEqual([]);
  });

  it('has patterns that are anchored at both ends and keep no position between two calls', () => {
    for (const pattern of FILE_KINDS.flatMap((k) => [k.folder, k.file]).filter((r) => r !== undefined)) {
      expect(pattern.source).toMatch(/^\^.*\$$/);
      expect(pattern.flags).toBe('');
    }
  });
});

describe('addPendingFileDeletions', () => {
  const fake = () => ({ $executeRaw: vi.fn(async (..._args: unknown[]) => 1) });

  it.each(refused.filter(([, t]) => t !== ''))('refuses %s before anything is written, and does not name it', async (_what, target) => {
    const tx = fake();
    const error = await addPendingFileDeletions(tx as never, FileBucket.PUBLIC, [allowed[1]!, target]).then(() => null, (e: Error) => e);
    expect(error).toBeInstanceOf(Error);
    expect(String(error!.stack!.split('\n    at ')[0])).not.toContain(target.trim());
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('refuses a good target in the other bucket', async () => {
    const tx = fake();
    await expect(addPendingFileDeletions(tx as never, FileBucket.PRIVATE, [folder])).rejects.toThrow('allow-list');
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });

  it('writes nothing for an empty list', async () => {
    const tx = fake();
    await addPendingFileDeletions(tx as never, FileBucket.PUBLIC, []);
    expect(tx.$executeRaw).not.toHaveBeenCalled();
  });
});
