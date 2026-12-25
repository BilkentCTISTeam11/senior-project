import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { presentationPrefix, presentationTag, PresentationViews } from './presentation.views';

const USER = '0198f1a2-0000-7000-8000-000000000001';
const OTHER = '0198f1a2-0000-7000-8000-000000000002';
const PROJECT = '0198f1a2-0000-7000-8000-0000000000a1';

describe('presentationPrefix', () => {
  it('is one closed folder per account and per project, without an id in it', () => {
    expect(presentationPrefix(USER)).toMatch(/^presentations\/[\w-]{22}\/$/);
    expect(presentationPrefix(USER, PROJECT)).toMatch(/^presentations\/[\w-]{22}\/[\w-]{22}\/$/);
    expect(presentationPrefix(USER, PROJECT).startsWith(presentationPrefix(USER))).toBe(true);
    expect(presentationPrefix(OTHER, PROJECT).startsWith(presentationPrefix(USER))).toBe(false);
    expect(presentationPrefix(USER, PROJECT)).not.toContain(USER);
  });

  it('refuses an empty id instead of naming a wider or shared folder', () => {
    expect(() => presentationTag('')).toThrow('empty id');
    expect(() => presentationPrefix('')).toThrow('empty id');
    expect(() => presentationPrefix('', PROJECT)).toThrow('empty id');
    expect(() => presentationPrefix(USER, '')).toThrow('empty id');
  });
});

describe('PresentationViews.deleteFiles', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** A bucket held in memory, with the prefix match of S3. */
  function bucket(...keys: string[]) {
    const held = new Set(keys);
    const storage = {
      listKeys: vi.fn(async (prefix: string) => [...held].filter((k) => k.startsWith(prefix))),
      deleteStrict: vi.fn(async (key: string) => void held.delete(key)),
    };
    return { held, storage, views: new PresentationViews({} as never, storage as never) };
  }
  const mine = [`${presentationPrefix(USER, PROJECT)}v1/render-1.webp`, `${presentationPrefix(USER, PROJECT)}product-photos/a.webp`];
  const theirs = `${presentationPrefix(OTHER, PROJECT)}v1/render-1.webp`;

  it('clears one account and no other; a second run has nothing to do and is done too', async () => {
    const b = bucket(...mine, theirs);
    expect(await b.views.deleteFiles(USER)).toBe('done');
    expect([...b.held]).toEqual([theirs]);
    expect(await b.views.deleteFiles(USER)).toBe('done');
    expect(b.storage.deleteStrict).toHaveBeenCalledTimes(2);
  });

  it('is pending after a failed list or delete, still removes the rest, and finishes on the next run', async () => {
    const b = bucket(...mine);
    b.storage.listKeys.mockRejectedValueOnce(new Error('storage down'));
    expect(await b.views.deleteFiles(USER)).toBe('pending');
    b.storage.deleteStrict.mockRejectedValueOnce(new Error('storage down'));
    expect(await b.views.deleteFiles(USER)).toBe('pending');
    expect([...b.held]).toEqual([mine[0]]);
    expect(await b.views.deleteFiles(USER)).toBe('done');
    expect(b.held.size).toBe(0);
    const logged = JSON.stringify(warn.mock.calls);
    for (const text of [USER, PROJECT, presentationTag(USER)]) expect(logged).not.toContain(text);
  });

  describe('storage that does not answer in time', () => {
    beforeEach(() => void vi.useFakeTimers());
    afterEach(() => void vi.useRealTimers());
    const never = () => new Promise<never>(() => undefined);

    it('a list or a delete without an answer is pending after 30 s, and no further call starts', async () => {
      const b = bucket(...mine);
      b.storage.listKeys.mockImplementationOnce(never);
      const listed = b.views.deleteFiles(USER);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await listed).toBe('pending');
      expect(b.storage.deleteStrict).not.toHaveBeenCalled();
      b.storage.deleteStrict.mockImplementationOnce(never);
      const deleted = b.views.deleteFiles(USER);
      await vi.advanceTimersByTimeAsync(30_000);
      expect(await deleted).toBe('pending');
      expect(b.storage.deleteStrict).toHaveBeenCalledTimes(1);
      expect(await b.views.deleteFiles(USER)).toBe('done');
    });

    it.each([['a project stops after 30 s', PROJECT, 'pending', 3], ['an account goes on', undefined, 'done', 5]] as const)('with slow answers %s', async (_name, project, answer, calls) => {
      const b = bucket(...Array.from({ length: 5 }, (_, i) => `${presentationPrefix(USER, PROJECT)}v1/render-${i}.webp`));
      b.storage.deleteStrict.mockImplementation(async (key) => {
        await new Promise((r) => setTimeout(r, 12_000));
        b.held.delete(key);
      });
      const cleared = b.views.deleteFiles(USER, project);
      await vi.advanceTimersByTimeAsync(60_000);
      expect(await cleared).toBe(answer);
      expect(b.storage.deleteStrict).toHaveBeenCalledTimes(calls);
      expect(b.held.size).toBe(5 - calls);
    });
  });

  it('touches nothing for an empty id', async () => {
    const b = bucket(...mine, theirs);
    expect(await b.views.deleteFiles('')).toBe('pending');
    expect(await b.views.deleteFiles(USER, '')).toBe('pending');
    expect(b.storage.listKeys).not.toHaveBeenCalled();
    expect(b.held.size).toBe(3);
  });
});
