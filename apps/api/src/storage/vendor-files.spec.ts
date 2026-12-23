import { describe, expect, it, vi } from 'vitest';
import { PrivateObjectExistsError } from './private-storage.service';
import { copyOldVendorFile, findUnreferenced, moveOldVendorFile, newVendorFileKey, parseVendorFileKey } from './vendor-files';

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
