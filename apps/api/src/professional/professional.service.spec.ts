import { Logger } from '@nestjs/common';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { PrivateStorageService } from '../storage/private-storage.service';
import { ProfessionalService } from './professional.service';

const USER = '0198f1a2-0000-7000-8000-000000000001';
const OTHER = '0198f1a2-0000-7000-8000-000000000002';
const doc = (userId: string, n: number) => `professionals/${userId}/documents/m${n}-0123456789ab.pdf`;

/** GENEL-10: the account deletion clears the documents by their folder, so a file no row knows any more is found too. */
describe('ProfessionalService.purgeDocuments', () => {
  let warn: ReturnType<typeof vi.spyOn>;
  beforeEach(() => {
    warn = vi.spyOn(Logger.prototype, 'warn').mockImplementation(() => undefined);
  });
  afterEach(() => {
    vi.restoreAllMocks();
  });

  /** The real private store over a bucket held in memory: the prefix match of S3 and pages of two keys. */
  function bucket(...keys: string[]) {
    const held = new Set(keys);
    const storage = new PrivateStorageService({ endpoint: 'http://127.0.0.1:1', region: 'auto', bucket: 'test-private', accessKeyId: 'a', secretAccessKey: 's', forcePathStyle: true, production: false });
    const send = vi.fn(async (command: { constructor: { name: string }; input: { Prefix?: string; Key?: string; ContinuationToken?: string } }) => {
      if (command.constructor.name === 'DeleteObjectCommand') return void held.delete(command.input.Key!);
      if (command.constructor.name !== 'ListObjectsV2Command') throw new Error(`unexpected ${command.constructor.name}`);
      const all = [...keys].filter((k) => k.startsWith(command.input.Prefix!) && held.has(k));
      const from = Number(command.input.ContinuationToken ?? 0);
      return { Contents: all.slice(from, from + 2).map((Key) => ({ Key })), IsTruncated: from + 2 < all.length, NextContinuationToken: String(from + 2) };
    });
    (storage as unknown as { client: { send: unknown } }).client.send = send;
    return { held, send, service: new ProfessionalService({} as never, storage, {} as never) };
  }

  it('clears every page of one account and nothing else; a second run has nothing to do and is done too', async () => {
    const theirs = [doc(OTHER, 1), `professionals/${USER}/other/m1-0123456789ab.pdf`, `professionals/${USER}0/documents/m1-0123456789ab.pdf`, `u/${USER}/rooms/r/0.jpg`];
    const b = bucket(...[1, 2, 3, 4, 5].map((n) => doc(USER, n)), ...theirs);
    expect(await b.service.purgeDocuments(USER)).toBe('done');
    expect([...b.held]).toEqual(theirs);
    b.send.mockClear();
    expect(await b.service.purgeDocuments(USER)).toBe('done');
    expect(b.send).toHaveBeenCalledTimes(1); // one empty listing
  });

  it('is pending after a failed list or delete, still removes the rest, and finishes on the next run', async () => {
    const b = bucket(doc(USER, 1), doc(USER, 2), doc(USER, 3));
    b.send.mockRejectedValueOnce(new Error(`no answer for ${doc(USER, 1)}`));
    expect(await b.service.purgeDocuments(USER)).toBe('pending');
    expect(b.held.size).toBe(3);
    const real = b.send.getMockImplementation()!;
    b.send.mockImplementation(async (command) => {
      if (command.input.Key === doc(USER, 1)) throw new Error('storage down');
      return real(command);
    });
    expect(await b.service.purgeDocuments(USER)).toBe('pending');
    expect([...b.held]).toEqual([doc(USER, 1)]);
    b.send.mockImplementation(real);
    expect(await b.service.purgeDocuments(USER)).toBe('done');
    expect(b.held.size).toBe(0);
    expect(warn).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(warn.mock.calls)).not.toContain(USER);
  });

  it.each(['', ' ', '/', '..', '%', 'undefined', USER.slice(0, 8), USER.toUpperCase(), `${USER}/`, `${USER}\n`])('makes no request for %j, which is no account id', async (id) => {
    const b = bucket(doc(USER, 1), doc(OTHER, 1), 'professionals//documents/a.pdf');
    expect(await b.service.purgeDocuments(id)).toBe('pending');
    expect(b.send).not.toHaveBeenCalled();
    expect(b.held.size).toBe(3);
  });

  it('has nothing to do without a private bucket: documents are refused there', async () => {
    expect(await new ProfessionalService({} as never, new PrivateStorageService(null), {} as never).purgeDocuments(USER)).toBe('done');
  });
});
