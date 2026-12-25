import { describe, expect, it, vi } from 'vitest';
import { PrivateObjectExistsError } from './private-storage.service';
import { VendorFilesService } from './vendor-files.service';
import { copyOldVendorFile, findUnreferenced, moveOldVendorFile, newVendorFileKey, parseVendorFileKey, referencedVendorFileKeys } from './vendor-files';

const VENDOR = '0198f1a2-3b4c-7d5e-8f60-123456789abc';
const OLD = `vendors/${VENDOR}/documents/mabc1234-0123456789ab.pdf`;
const pdf = Buffer.from('%PDF-1.4 sample');

/** Two buckets in memory, with the methods the move uses. */
function buckets(asset: Record<string, Buffer> = {}, priv: Record<string, Buffer> = {}) {
  const a = new Map(Object.entries(asset));
  const p = new Map(Object.entries(priv));
  return {
    a, p,
    asset: { readObject: vi.fn(async (key: string) => a.get(key) ?? null), deleteStrict: vi.fn(async (key: string) => void a.delete(key)) },
    priv: {
      head: vi.fn(async (key: string) => (p.has(key) ? { bytes: p.get(key)!.length, contentType: undefined, metadata: {} } : null)),
      read: vi.fn(async (key: string) => p.get(key) ?? null),
      put: vi.fn(async (key: string, body: Buffer | Uint8Array, _type: string, options?: { ifNoneMatch?: boolean }) => {
        if (options?.ifNoneMatch && p.has(key)) throw new PrivateObjectExistsError(key);
        p.set(key, Buffer.from(body));
        return key;
      }),
    },
  };
}

describe('vendor file keys', () => {
  it('a new key is private, holds no name and carries its creation time', () => {
    const key = newVendorFileKey(VENDOR, 'appeals', 'pdf', 1_800_000_000_000);
    expect(key).toMatch(new RegExp(`^vendor-files/${VENDOR}/appeals/[0-9a-z]+-[0-9a-f]{12}\\.pdf$`));
    expect(parseVendorFileKey(key)).toEqual({ old: false, privateKey: key, createdAt: 1_800_000_000_000 });
  });

  it('an old key maps to one fixed private key that does not give the old name away', () => {
    const parsed = parseVendorFileKey(OLD)!;
    expect(parsed.old).toBe(true);
    expect(parsed.privateKey).toMatch(new RegExp(`^vendor-files/${VENDOR}/documents/m-[0-9a-f]{40}\\.pdf$`));
    expect(parsed.privateKey).not.toContain('mabc1234');
    expect(parsed.privateKey).not.toContain('0123456789ab');
    expect(parseVendorFileKey(OLD)!.privateKey).toBe(parsed.privateKey);
    expect(parseVendorFileKey(parsed.privateKey)).toEqual({ old: false, privateKey: parsed.privateKey, createdAt: null });
  });

  it('nothing else is a vendor file', () => {
    for (const key of ['', 'products/x/raw/a.glb', `vendors/${VENDOR}/logo/a.png`, `vendors/../documents/a.pdf`, `vendors/${VENDOR}/documents/../../x.pdf`, `vendors/${VENDOR}/documents/a/b.pdf`, `vendor-files/${VENDOR}/other/m-1.pdf`, `https://assets.example/${OLD}`]) {
      expect(parseVendorFileKey(key), key).toBeNull();
    }
  });
});

describe('copyOldVendorFile (opening an old file)', () => {
  it('copies once with the type of the content and leaves the original', async () => {
    const b = buckets({ [OLD]: pdf });
    expect(await copyOldVendorFile(b.asset, b.priv, OLD)).toBe('copied');
    expect(b.priv.put).toHaveBeenCalledWith(parseVendorFileKey(OLD)!.privateKey, pdf, 'application/pdf', { ifNoneMatch: true });
    expect(await copyOldVendorFile(b.asset, b.priv, OLD)).toBe('present');
    expect(b.priv.put).toHaveBeenCalledTimes(1);
    expect(b.a.has(OLD)).toBe(true);
  });

  it('content that is none of the accepted types is stored as a download, never as HTML', async () => {
    const b = buckets({ [OLD]: Buffer.from('<html><script>1</script></html>') });
    await copyOldVendorFile(b.asset, b.priv, OLD);
    expect(b.priv.put.mock.calls[0]![2]).toBe('application/octet-stream');
  });

  it('two openings at once both succeed; a file that is nowhere is missing', async () => {
    const b = buckets({ [OLD]: pdf });
    b.priv.head.mockResolvedValue(null);
    await copyOldVendorFile(b.asset, b.priv, OLD);
    expect(await copyOldVendorFile(b.asset, b.priv, OLD)).toBe('present');
    expect(await copyOldVendorFile(buckets().asset, buckets().priv, OLD)).toBe('missing');
  });
});

describe('moveOldVendorFile (the command)', () => {
  it('deletes the original only after the copy was read back and is the same', async () => {
    const b = buckets({ [OLD]: pdf });
    expect(await moveOldVendorFile(b.asset, b.priv, OLD)).toBe('moved');
    expect(b.a.has(OLD)).toBe(false);
    expect(b.p.get(parseVendorFileKey(OLD)!.privateKey)).toEqual(pdf);
    expect(b.priv.read.mock.invocationCallOrder[0]!).toBeLessThan(b.asset.deleteStrict.mock.invocationCallOrder[0]!);
    expect(await moveOldVendorFile(b.asset, b.priv, OLD)).toBe('missing'); // the original is gone: nothing left to do
  });

  it('keeps the original when the copy differs or cannot be read back', async () => {
    const other = buckets({ [OLD]: pdf }, { [parseVendorFileKey(OLD)!.privateKey]: Buffer.from('%PDF other') });
    expect(await moveOldVendorFile(other.asset, other.priv, OLD)).toBe('different');
    const lost = buckets({ [OLD]: pdf });
    lost.priv.read.mockResolvedValue(null);
    expect(await moveOldVendorFile(lost.asset, lost.priv, OLD)).toBe('different');
    for (const b of [other, lost]) {
      expect(b.asset.deleteStrict).not.toHaveBeenCalled();
      expect(b.a.has(OLD)).toBe(true);
    }
  });
});

describe('VendorFilesService: removing a file (GENEL-23)', () => {
  function harness(asset: Record<string, Buffer> = {}, priv: Record<string, Buffer> = {}) {
    const b = buckets(asset, priv);
    const recorded: unknown[] = [];
    const tx = { $executeRaw: vi.fn(async (_sql: unknown, rows: { values: unknown[] }) => recorded.push(...rows.values)) };
    const service = new VendorFilesService({ ...b.priv, enabled: true } as never, b.asset as never);
    return { ...b, tx, recorded, copy: (key: string) => service.copyBeforeRemoval(key), remove: (key: string, copied?: string) => service.removeInTransaction(tx as never, key, copied) };
  }
  const COPY = parseVendorFileKey(OLD)!.privateKey;
  const refused = { status: 503, response: { code: 'DOCUMENT_DELETE_FAILED' } };

  it('a new file: no copy; recorded in the transaction, and nothing is deleted yet', async () => {
    const key = newVendorFileKey(VENDOR, 'documents', 'pdf');
    const h = harness({}, { [key]: pdf });
    await h.copy(key);
    expect(h.priv.put).not.toHaveBeenCalled();
    expect(await h.remove(key)).toMatchObject({ privateKey: key, old: false });
    expect(h.recorded).toEqual(['PRIVATE', key]);
    expect([h.p.has(key), h.asset.deleteStrict.mock.calls]).toEqual([true, []]);
  });

  it('an old file: its private copy first, then the record, then the original goes', async () => {
    const h = harness({ [OLD]: pdf });
    await h.copy(OLD);
    expect([h.p.get(COPY), h.a.has(OLD), h.recorded]).toEqual([pdf, true, []]);
    h.asset.deleteStrict.mockImplementation(async (key) => {
      expect(h.recorded).toEqual(['PRIVATE', COPY]);
      h.a.delete(key);
    });
    h.priv.head.mockClear();
    expect(await h.remove(OLD, OLD)).toMatchObject({ privateKey: COPY, old: true });
    expect(h.a.has(OLD)).toBe(false);
    for (const call of [h.priv.head, h.asset.readObject]) expect(call.mock.calls.length).toBeLessThanOrEqual(1); // none in the transaction
  });

  it('an old file that cannot be copied, or whose original cannot be deleted: the removal fails and the original stays', async () => {
    const fail = async () => { throw new Error(`down for ${OLD}`); };
    const h = harness({ [OLD]: pdf });
    h.priv.put.mockImplementationOnce(fail);
    await expect(h.copy(OLD)).rejects.toMatchObject(refused);
    h.asset.deleteStrict.mockImplementationOnce(fail);
    await expect(h.remove(OLD, OLD)).rejects.toMatchObject(refused);
    expect(h.a.has(OLD)).toBe(true);
  });

  it('an old file in the locked row that was not the one copied before is not touched', async () => {
    const other = `vendors/${VENDOR}/appeals/mabc1234-ba9876543210.pdf`;
    for (const copied of [undefined, other]) {
      const h = harness({ [OLD]: pdf });
      await expect(h.remove(OLD, copied)).rejects.toMatchObject(refused);
      expect([h.a.has(OLD), h.asset.deleteStrict.mock.calls]).toEqual([true, []]);
    }
  });

  it('a key of any other form names no file of ours: its row may go, and nothing is recorded', async () => {
    const h = harness();
    await h.copy('products/x/raw/a.glb');
    expect(await h.remove('products/x/raw/a.glb')).toBeNull();
    expect(h.tx.$executeRaw).not.toHaveBeenCalled();
  });
});

describe('referencedVendorFileKeys', () => {
  const OTHER = '0198f1a2-3b4c-7d5e-8f60-123456789abd';
  it('gives the keys of documents and appeals of everybody, or of one vendor', async () => {
    const rows = [VENDOR, OTHER].map((vendorId) => ({ vendorId, key: newVendorFileKey(vendorId, 'documents', 'pdf'), documents: [{ key: newVendorFileKey(vendorId, 'appeals', 'pdf') }] }));
    const findMany = async ({ where }: { where?: { vendorId?: string } }) => rows.filter((r) => !where?.vendorId || r.vendorId === where.vendorId);
    const db = { vendorDocument: { findMany }, vendorAppeal: { findMany } } as never;
    const keys = (r: (typeof rows)[number]) => [r.key, r.documents[0]!.key];
    expect((await referencedVendorFileKeys(db)).sort()).toEqual(rows.flatMap(keys).sort());
    expect((await referencedVendorFileKeys(db, OTHER)).sort()).toEqual(keys(rows[1]!).sort());
  });
});

describe('findUnreferenced', () => {
  const now = 1_800_000_000_000;
  const old = newVendorFileKey(VENDOR, 'documents', 'pdf', now - 2 * 3_600_000);
  const fresh = newVendorFileKey(VENDOR, 'documents', 'pdf', now - 60_000);

  it('an object without a row, except one so new that its row may still be on the way', () => {
    expect(findUnreferenced([old, fresh], [], now)).toEqual([old]);
    expect(findUnreferenced([old, fresh], [old], now)).toEqual([]);
  });

  it('a row with the old key covers its private copy; other objects are never touched', () => {
    const copy = parseVendorFileKey(OLD)!.privateKey;
    expect(findUnreferenced([copy, OLD, 'vendor-files/readme.txt'], [OLD], now)).toEqual([]);
    expect(findUnreferenced([copy, 'vendor-files/readme.txt'], [], now)).toEqual([copy]);
  });
});
