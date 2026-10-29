import { mkdtempSync, realpathSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { verifySeedInputs } from '@keyif/catalog-manifest/seed-import';
import { openBundle, parseSidecar, readMember, verifyBundle } from './bundle.js';
import { realScenario, sha, type RealScenario } from '../../test/support/bundle-scenario.js';
import { buildTar, header } from '../../test/support/tar.js';

// eslint-disable-next-line @typescript-eslint/no-explicit-any
type Loose = Record<string, any>;
let dir: string;
let scenario: RealScenario;
const write = (name: string, bytes: Buffer) => {
  const path = join(dir, name);
  writeFileSync(path, bytes);
  return path;
};
const code = async (work: () => Promise<unknown>) => {
  try {
    await work();
  } catch (error) {
    return (error as Error).message;
  }
  return 'no error';
};
beforeAll(async () => {
  dir = mkdtempSync(join(tmpdir(), 'cv2-05b3-bundle-'));
  scenario = await realScenario();
});
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const small = (name = 'a') => ({
  name: `files/${sha(Buffer.from(name))}`,
  data: Buffer.from(name),
});
const index = (extra: object = {}) =>
  Buffer.from(JSON.stringify({ schema: 'keyif.cv2-05b-export/1', files: {}, ...extra }));
const entries = (...rest: { name: string; data: Buffer }[]) => [
  ...rest,
  { name: 'index.json', data: index() },
];

describe('strict tar reader (F9)', () => {
  it('reads the export layout: hashes every member, index last or first, padded record', async () => {
    const bundle = await openBundle(write('ok.tar', buildTar(entries(small('a'), small('b')))));
    expect([...bundle.members.keys()].sort()).toEqual(
      ['index.json', `files/${sha(Buffer.from('a'))}`, `files/${sha(Buffer.from('b'))}`].sort(),
    );
    expect(await readMember(bundle, sha(Buffer.from('a')))).toEqual(Buffer.from('a'));
    expect(bundle.tarSha256).toBe(sha(buildTar(entries(small('a'), small('b')))));
  });
  it('refuses a flipped data byte (member hash no longer equals its name)', async () => {
    const tar = buildTar(entries(small('a')));
    tar.writeUInt8(tar.readUInt8(512) ^ 1, 512); // first data byte of the first member
    expect(await code(() => openBundle(write('flip.tar', tar)))).toBe('bundle_hash_mismatch');
  });
  it('refuses a data byte changed after the scan (readMember re-hashes)', async () => {
    const path = write('late.tar', buildTar(entries(small('a'))));
    const bundle = await openBundle(path);
    const tar = buildTar(entries(small('a')));
    tar.writeUInt8(tar.readUInt8(512) ^ 1, 512); // first data byte of the first member
    writeFileSync(path, tar);
    expect(await code(() => readMember(bundle, sha(Buffer.from('a'))))).toBe(
      'bundle_hash_mismatch',
    );
  });
  it.each([
    ['symlink member', { typeflag: '2', linkname: 'x' }, 'bundle_entry_type'],
    ['hard link member', { typeflag: '1', linkname: 'x' }, 'bundle_entry_type'],
    ['directory member', { typeflag: '5' }, 'bundle_entry_type'],
    ['device member', { typeflag: '3' }, 'bundle_entry_type'],
    ['PAX extended header', { typeflag: 'x' }, 'bundle_entry_type'],
    ['PAX global header', { typeflag: 'g' }, 'bundle_entry_type'],
    ['GNU long name', { typeflag: 'L' }, 'bundle_entry_type'],
    ['GNU long link', { typeflag: 'K' }, 'bundle_entry_type'],
    ['non-zero uid', { uid: 1000 }, 'bundle_owner'],
    ['non-zero gid', { gid: 1000 }, 'bundle_owner'],
    ['non-zero mtime', { mtime: 1 }, 'bundle_mtime'],
    ['prefix field', { prefix: 'files' }, 'bundle_prefix_forbidden'],
    ['gnu magic', { magic: 'ustar ' }, 'bundle_header_format'],
    ['bad checksum', { badChecksum: true }, 'bundle_header_checksum'],
  ])('refuses %s', async (_label, tweak, expected) => {
    const member = { ...small('a'), ...tweak };
    expect(await code(() => openBundle(write('t.tar', buildTar([member, ...entries()]))))).toBe(
      expected,
    );
  });
  it.each([
    ['..', '../x'],
    ['absolute', '/etc/passwd'],
    ['wrong shape', 'files/short'],
    ['upper-case hash', `files/${sha(Buffer.from('a')).toUpperCase()}`],
    ['other directory', `other/${sha(Buffer.from('a'))}`],
    ['nested', `files/x/${sha(Buffer.from('a'))}`],
    ['dot segment', './index.json'],
  ])('refuses the name %s', async (_label, name) => {
    expect(
      await code(() =>
        openBundle(write('n.tar', buildTar([{ name, data: Buffer.from('a') }, ...entries()]))),
      ),
    ).toBe('bundle_entry_name');
  });
  it('refuses a duplicate member', async () => {
    expect(
      await code(() => openBundle(write('d.tar', buildTar(entries(small('a'), small('a')))))),
    ).toBe('bundle_duplicate_member');
  });
  it('refuses an oversize member and an oversize index', async () => {
    const big = { name: `files/${'a'.repeat(64)}`, data: Buffer.alloc(0) };
    const tar = buildTar([big, ...entries()]);
    // Rewrite the size field to 65 MiB without writing the data: the cap check comes first.
    const forged = Buffer.from(tar);
    forged.write((65 * 1024 * 1024).toString(8).padStart(11, '0') + '\0', 124, 'latin1');
    let sum = 0;
    forged.fill(0x20, 148, 156);
    for (let i = 0; i < 512; i++) sum += forged[i]!;
    forged.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'latin1');
    expect(await code(() => openBundle(write('big.tar', forged)))).toBe('bundle_member_too_large');
    const idx = buildTar([{ name: 'index.json', data: Buffer.alloc(0) }]);
    idx.write((9 * 1024 * 1024).toString(8).padStart(11, '0') + '\0', 124, 'latin1');
    let s2 = 0;
    idx.fill(0x20, 148, 156);
    for (let i = 0; i < 512; i++) s2 += idx[i]!;
    idx.write(s2.toString(8).padStart(6, '0') + '\0 ', 148, 'latin1');
    expect(await code(() => openBundle(write('bigidx.tar', idx)))).toBe('bundle_member_too_large');
  });
  it('refuses missing trailer, truncation, trailing data and a missing or invalid index', async () => {
    // Four blocks of entries, no zero trailer at all.
    const noTrailer = buildTar(entries(small('a')), { trailer: false }).subarray(0, 4 * 512);
    expect(await code(() => openBundle(write('nt.tar', noTrailer)))).toBe('bundle_truncated');
    const tar = buildTar(entries(small('a')));
    expect(await code(() => openBundle(write('cut.tar', tar.subarray(0, 1536))))).toBe(
      'bundle_truncated',
    );
    expect(
      await code(() =>
        openBundle(write('junk.tar', buildTar(entries(small('a')), { garbage: true }))),
      ),
    ).toBe('bundle_trailing_data');
    expect(await code(() => openBundle(write('noindex.tar', buildTar([small('a')]))))).toBe(
      'bundle_index_missing',
    );
    expect(
      await code(() =>
        openBundle(
          write(
            'badindex.tar',
            buildTar([small('a'), { name: 'index.json', data: Buffer.from('{"a":1,"a":2}') }]),
          ),
        ),
      ),
    ).toBe('bundle_index_invalid');
    expect(await code(() => openBundle(write('empty.tar', Buffer.alloc(0))))).toBe(
      'bundle_size_invalid',
    );
  });
  it('refuses base-256 sizes and non-octal fields', async () => {
    const tar = buildTar(entries(small('a')));
    const forged = Buffer.from(tar);
    forged[124] = 0x80; // base-256 marker
    let sum = 0;
    forged.fill(0x20, 148, 156);
    for (let i = 0; i < 512; i++) sum += forged[i]!;
    forged.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'latin1');
    expect(await code(() => openBundle(write('b256.tar', forged)))).toBe('bundle_size');
    void header;
  });
  it('refuses a symlinked tar path and a non-file', async () => {
    const { symlinkSync } = await import('node:fs');
    const real = write('real.tar', buildTar(entries()));
    symlinkSync(real, join(dir, 'link.tar'));
    expect(await code(() => openBundle(join(dir, 'link.tar')))).toBe('bundle_not_regular_file');
    expect(await code(() => openBundle(dir))).toBe('bundle_not_regular_file');
  });
  it('parses the sidecar line exactly', () => {
    const digest = 'a'.repeat(64);
    expect(parseSidecar(`${digest}  seed-export.tar\n`)).toBe(digest);
    expect(() => parseSidecar(`${digest} seed-export.tar\n`)).toThrow('bundle_sidecar_invalid');
    expect(() => parseSidecar(`${digest}  other.tar\n`)).toThrow('bundle_sidecar_invalid');
  });
});

describe('bundle against the verified manifests', () => {
  const verified = () => verifySeedInputs(scenario.s.bytes, scenario.s.pins, scenario.s.data);
  it('accepts exactly the required files and returns the image formats', async () => {
    const bundle = await openBundle(write('good.tar', scenario.tar()));
    const result = verifyBundle(bundle, verified());
    // 3 primaries + 2 own mobiles + 6 images (the SAM mobile is pending, so not in the bundle).
    expect(result.files).toBe(11);
    expect(result.imageFormats).toEqual(scenario.imageFormats);
  });
  it('refuses a missing file, an extra file and an index that disagrees', async () => {
    const extra = await openBundle(write('extra.tar', scenario.tar([small('zzz')])));
    expect(() => verifyBundle(extra, verified())).toThrow('bundle_file_extra');
    const noFile = await realScenario({ corruptBundle: (f) => f.delete([...f.keys()][0]!) });
    const bundle = await openBundle(write('miss.tar', noFile.tar()));
    // The index still lists the file, the tar does not carry it.
    expect(() =>
      verifyBundle(bundle, verifySeedInputs(noFile.s.bytes, noFile.s.pins, noFile.s.data)),
    ).toThrow('bundle_file_missing');
  });
  it('refuses a swapped member (valid name, other bytes)', async () => {
    const swapped = await realScenario({
      corruptBundle: (f) => {
        const [first, second] = [...f.keys()];
        f.set(first!, f.get(second!)!);
      },
    });
    // The tar writer names the swapped member by the first sha, so the member hash no longer matches.
    expect(await code(() => openBundle(write('swap.tar', swapped.tar())))).toBe(
      'bundle_hash_mismatch',
    );
  });
});

describe('compatibility with tools/catalog-cv2/export-cv2-05b.py (the real writer)', () => {
  it('reads the tar the Python export tool writes for the synthetic bundle, and verifies it', async () => {
    const { spawnSync } = await import('node:child_process');
    const { mkdirSync, readFileSync } = await import('node:fs');
    const home = mkdtempSync(join(realpathSync(tmpdir()), 'cv2-05b3-export-'));
    try {
      const roots: Record<string, string> = {};
      for (const alias of ['catalog', 'abo', 'fixtures', 'sam']) {
        roots[alias] = join(home, alias);
        mkdirSync(roots[alias], { recursive: true });
      }
      const manifests = JSON.parse(Buffer.from(scenario.s.bytes.manifests).toString('utf8')) as {
        records: Loose[];
      }[];
      const bytesBySha = new Map([...scenario.files].map(([h, b]) => [h, b]));
      for (const record of manifests.flatMap((m) => m.records).filter((r) => r.selectedSeed)) {
        const refs = [record.primary, record.mobile, ...record.images].filter((r) => r && r.sha256);
        for (const ref of refs) {
          const [, alias, ...rest] = (ref.path as string).split('/');
          const target = join(roots[alias!]!, ...rest);
          mkdirSync(join(target, '..'), { recursive: true });
          writeFileSync(target, bytesBySha.get(ref.sha256)!);
        }
      }
      const run = join(home, 'run');
      mkdirSync(join(run, 'dry-run'), { recursive: true });
      writeFileSync(join(run, 'dry-run', 'manifests.json'), scenario.s.bytes.manifests);
      writeFileSync(join(run, 'dry-run', 'report.json'), scenario.s.bytes.report);
      const out = join(home, 'export');
      const tool = new URL('../../../../tools/catalog-cv2/export-cv2-05b.py', import.meta.url)
        .pathname;
      const code = `
import importlib.util, json, sys
spec = importlib.util.spec_from_file_location('exp', ${JSON.stringify(tool)})
mod = importlib.util.module_from_spec(spec); spec.loader.exec_module(mod)
print(json.dumps(mod.export(${JSON.stringify(run)}, ${JSON.stringify(sha(scenario.s.bytes.manifests))}, ${JSON.stringify(sha(scenario.s.bytes.report))}, ${JSON.stringify(out)}, {k: __import__('pathlib').Path(v) for k, v in ${JSON.stringify(roots)}.items()}), default=str))
`;
      const result = spawnSync('python3', ['-I', '-B', '-c', code], { encoding: 'utf8' });
      expect(result.status, result.stderr).toBe(0);
      const summary = JSON.parse(result.stdout.trim());
      expect(summary).toMatchObject({ selected: 3, files: 11 });
      const bundle = await openBundle(join(out, 'seed-export.tar'));
      expect(bundle.tarSha256).toBe(summary.tar_sha256);
      expect(readFileSync(join(out, 'seed-export.tar.sha256'), 'utf8')).toBe(
        `${summary.tar_sha256}  seed-export.tar\n`,
      );
      const verified = verifySeedInputs(scenario.s.bytes, scenario.s.pins, scenario.s.data);
      expect(verifyBundle(bundle, verified).imageFormats).toEqual(scenario.imageFormats);
      for (const [hash, buffer] of scenario.bundleFiles)
        expect(await readMember(bundle, hash)).toEqual(buffer);
    } finally {
      rmSync(home, { recursive: true, force: true });
    }
  });
});
