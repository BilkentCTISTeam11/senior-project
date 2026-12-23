import { describe, expect, it, vi } from 'vitest';
import { newVendorFileKey, parseVendorFileKey } from '../storage/vendor-files';
import { main, parseArgs, UsageError, type Deps } from './vendor-files-move';

const VENDOR = '0198f1a2-3b4c-7d5e-8f60-123456789abc';
const ENV = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/genel_c_e2e', S3_ENDPOINT: 'http://localhost:9000', S3_BUCKET: 'x-e2e', S3_PRIVATE_BUCKET: 'x-e2e-private',
  S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's',
};
const args = (...extra: string[]) => ['--expect-database', 'genel_c_e2e', '--expect-bucket', 'x-e2e', '--expect-private-bucket', 'x-e2e-private', ...extra];
const doc = `vendors/${VENDOR}/documents/mabc1234-0123456789ab.pdf`;
const appeal = `vendors/${VENDOR}/appeals/mabc1234-0123456789ac.png`;
const orphan = `vendors/${VENDOR}/documents/mabc1234-0123456789ad.pdf`;
const logo = `vendors/${VENDOR}/logo/a.png`;
const pdf = Buffer.from('%PDF-1.4 sample');

function deps(asset: string[], refs: string[], priv: string[] = [], database = 'genel_c_e2e') {
  const a = new Map(asset.map((k) => [k, pdf]));
  const p = new Map(priv.map((k) => [k, pdf]));
  const lines: string[] = [];
  const errors: string[] = [];
  const close = vi.fn(async () => undefined);
  const store = {
    listKeys: async (prefix: string) => [...a.keys()].filter((k) => k.startsWith(prefix)),
    readObject: async (k: string) => a.get(k) ?? null,
    deleteStrict: vi.fn(async (k: string) => void a.delete(k)),
  };
  const privateStore = {
    list: async (prefix: string) => [...p.keys()].filter((k) => k.startsWith(prefix)),
    head: async (k: string) => (p.has(k) ? { bytes: 1, contentType: undefined, metadata: {} } : null),
    read: async (k: string) => p.get(k) ?? null,
    put: vi.fn(async (k: string, body: Buffer | Uint8Array) => { p.set(k, Buffer.from(body)); return k; }),
    delete: vi.fn(async (k: string) => void p.delete(k)),
  };
  const d: Deps = {
    open: () => ({ currentDatabase: async () => database, references: async () => refs, asset: store, priv: privateStore, close }),
    out: (l) => lines.push(l), err: (l) => errors.push(l),
  };
  return { d, a, p, store, privateStore, lines, errors, close, text: () => [...lines, ...errors].join('\n') };
}

describe('vendor-files-move', () => {
  it('needs the three expected names', () => {
    expect(parseArgs(['--', ...args('--yes', '--allow-remote', '--delete-unreferenced')])).toEqual({
      expectDatabase: 'genel_c_e2e', expectBucket: 'x-e2e', expectPrivateBucket: 'x-e2e-private', yes: true, allowRemote: true, deleteUnreferenced: true,
    });
    for (const bad of [[], ['--expect-database', 'd'], args('--nope'), ['--expect-database']]) expect(() => parseArgs(bad)).toThrow(UsageError);
  });

  it('refuses another database, other buckets and a remote store without --allow-remote', async () => {
    const wrong = deps([doc], [doc], [], 'keyif');
    expect(await main(args('--yes'), ENV, wrong.d)).toBe(1);
    expect(await main(args('--yes'), { ...ENV, S3_BUCKET: 'other' }, wrong.d)).toBe(1);
    expect(await main(args('--yes'), { ...ENV, S3_PRIVATE_BUCKET: '' }, wrong.d)).toBe(1);
    expect(await main(args('--yes'), { ...ENV, S3_ENDPOINT: 'https://abc.r2.cloudflarestorage.com' }, wrong.d)).toBe(1);
    expect(wrong.a.has(doc)).toBe(true);
    expect(wrong.p.size).toBe(0);
  });

  it('a dry run counts and changes nothing; no line holds a key, a name or an id', async () => {
    const x = deps([doc, appeal, orphan, logo], [doc, appeal]);
    expect(await main(args(), ENV, x.d)).toBe(0);
    expect(x.a.size).toBe(4);
    expect(x.p.size).toBe(0);
    expect(x.text()).toContain('2 old files to move');
    expect(x.text()).toContain('1 old file no row points at');
    expect(x.text()).toContain('dry run');
    expect(x.text()).not.toMatch(new RegExp(`${VENDOR}|mabc1234|vendors/`));
  });

  it('moves, leaves everything else, and finds nothing the second time', async () => {
    const x = deps([doc, appeal, orphan, logo], [doc, appeal]);
    expect(await main(args('--yes'), ENV, x.d)).toBe(0);
    expect([...x.a.keys()]).toEqual([orphan, logo]);
    expect([...x.p.keys()].sort()).toEqual([doc, appeal].map((k) => parseVendorFileKey(k)!.privateKey).sort());
    expect(x.text()).toContain('2 moved, 0 kept');
    x.lines.length = 0;
    expect(await main(args('--yes'), ENV, x.d)).toBe(0);
    expect(x.text()).toContain('0 old files to move');
    expect(x.close).toHaveBeenCalledTimes(2);
  });

  it('files without a row go only with --delete-unreferenced, in both buckets', async () => {
    const lost = newVendorFileKey(VENDOR, 'documents', 'pdf', Date.now() - 7_200_000);
    const x = deps([orphan, logo], [], [lost]);
    await main(args('--yes'), ENV, x.d);
    expect(x.a.size + x.p.size).toBe(3);
    expect(await main(args('--yes', '--delete-unreferenced'), ENV, x.d)).toBe(0);
    expect([...x.a.keys()]).toEqual([logo]);
    expect(x.p.size).toBe(0);
  });

  it('with a row it cannot read, --delete-unreferenced deletes nothing and exits 1', async () => {
    const x = deps([orphan, logo], ['x-1']);
    expect(await main(args('--yes', '--delete-unreferenced'), ENV, x.d)).toBe(1);
    expect(x.a.size).toBe(2);
    expect(x.text()).toContain('unknown key');
  });

  it('a copy that differs, or a failure, keeps the original, goes on and exits 1', async () => {
    const x = deps([doc, appeal], [doc, appeal]);
    x.p.set(parseVendorFileKey(doc)!.privateKey, Buffer.from('%PDF other'));
    expect(await main(args('--yes'), ENV, x.d)).toBe(1);
    expect([...x.a.keys()]).toEqual([doc]);
    const y = deps([doc, appeal], [doc, appeal]);
    y.privateStore.put.mockRejectedValueOnce(new Error(`denied ${doc}`));
    expect(await main(args('--yes'), ENV, y.d)).toBe(1);
    expect(y.a.size).toBe(1);
    expect(y.text()).not.toContain(VENDOR);
  });

  it('reports rows whose file is in neither bucket and rows with an unknown key', async () => {
    const x = deps([], [doc, 'x-1']);
    expect(await main(args(), ENV, x.d)).toBe(0);
    expect(x.text()).toContain('1 row without a file');
    expect(x.text()).toContain('1 row with an unknown key');
  });
});
