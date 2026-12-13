import { mkdtempSync, mkdirSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { ensureBucket } from '../storage/ensure-bucket';
import { main, parseArgs } from './light-profiles-cli';
import { createEnvLightProfileStorage, defaultIesSeedDir, inspectSeedProfiles, s3PublicUrl } from './seed-light-profiles';

vi.mock('../storage/ensure-bucket', () => ({ ensureBucket: vi.fn(async () => undefined) }));

const REPO_IES = resolve(__dirname, '../../prisma/seed/ies');

describe('S9: light profile seed is production-safe', () => {
  it('stores the public URL under ASSET_PUBLIC_URL (the base the API serves assets from), not the S3 endpoint', () => {
    expect(s3PublicUrl({ ASSET_PUBLIC_URL: 'https://assets.example.app/', S3_ENDPOINT: 'https://acc.r2.example', S3_BUCKET: 'b' }, 'light-profiles/x.ies')).toBe(
      'https://assets.example.app/light-profiles/x.ies',
    );
    // A bare dev script without ASSET_PUBLIC_URL keeps the old path-style URL.
    expect(s3PublicUrl({ S3_ENDPOINT: 'http://localhost:9010/', S3_BUCKET: 'keyif' }, 'light-profiles/x.ies')).toBe(
      'http://localhost:9010/keyif/light-profiles/x.ies',
    );
  });

  it('finds the IES files in the image asset directory first, then the repo seed directory', () => {
    const root = mkdtempSync(join(tmpdir(), 'ies-'));
    const assets = join(root, 'assets');
    mkdirSync(assets);
    writeFileSync(join(assets, 'profiles.json'), '{}');
    expect(defaultIesSeedDir([assets, REPO_IES])).toBe(assets);
    expect(defaultIesSeedDir([join(root, 'missing'), REPO_IES])).toBe(REPO_IES);
    expect(() => defaultIesSeedDir([join(root, 'missing')])).toThrow(/no profiles.json/);
  });

  it('never creates or reconfigures the bucket in production (object-scoped R2 token); dev still ensures it', async () => {
    vi.mocked(ensureBucket).mockClear();
    const base = { S3_BUCKET: 'b', S3_ENDPOINT: 'http://localhost:1', S3_ACCESS_KEY_ID: 'a', S3_SECRET_ACCESS_KEY: 's', ASSET_PUBLIC_URL: 'https://assets.example.app' };
    await createEnvLightProfileStorage({ ...base, NODE_ENV: 'production' });
    expect(ensureBucket).not.toHaveBeenCalled();
    await createEnvLightProfileStorage({ ...base, NODE_ENV: 'development' });
    expect(ensureBucket).toHaveBeenCalledTimes(1);
  });

  it('inspectSeedProfiles validates the 24 shipped profiles and 47 type mappings', () => {
    expect(inspectSeedProfiles(REPO_IES)).toEqual({ profiles: 24, typeMappings: 47 });
  });
});

describe('S9: light-profiles CLI', () => {
  afterEach(() => vi.restoreAllMocks());

  it('parses --expect-database and --dry-run and refuses anything else', () => {
    expect(parseArgs(['--expect-database', 'keyif', '--dry-run'])).toEqual({ expectDatabase: 'keyif', dryRun: true });
    expect(parseArgs(['--expect-database=keyif'])).toEqual({ expectDatabase: 'keyif', dryRun: false });
    expect(() => parseArgs(['--expect-database'])).toThrow(/needs a database name/);
    expect(() => parseArgs(['--force'])).toThrow(/Unknown argument/);
  });

  it('refuses without --expect-database or with the wrong database (exit 2), before touching anything', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const env = { DATABASE_URL: 'postgresql://u:p@localhost:1/keyif' };
    expect(await main([], env)).toBe(2);
    expect(await main(['--expect-database', 'other'], env)).toBe(2);
    expect(err.mock.calls.flat().join(' ')).toMatch(/expect-database|mismatch/);
  });

  it('dry run validates the files and writes nothing (no database or storage connection is made)', async () => {
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    // Port 1 is never listening: any connection attempt would fail the run.
    const env = {
      DATABASE_URL: 'postgresql://u:p@localhost:1/keyif',
      NODE_ENV: 'production',
      ASSET_PUBLIC_URL: 'https://assets.example.app',
      S3_BUCKET: 'b',
      S3_ENDPOINT: 'https://acc.r2.example',
      S3_ACCESS_KEY_ID: 'id',
      S3_SECRET_ACCESS_KEY: 'secret',
    };
    expect(await main(['--expect-database', 'keyif', '--dry-run'], env)).toBe(0);
    const out = log.mock.calls.flat().join('\n');
    expect(out).toContain('database=keyif');
    expect(out).toContain('public=https://assets.example.app/light-profiles/');
    expect(out).toContain('dry run, 24 profiles and 47 type mappings valid; nothing written');
    expect(out).not.toContain('u:p');
    expect(out).not.toContain('secret');
  });

  it('in production refuses missing storage settings (exit 2) instead of falling back to development defaults', async () => {
    const err = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const env = { DATABASE_URL: 'postgresql://u:p@localhost:1/keyif', NODE_ENV: 'production', S3_BUCKET: 'b' };
    expect(await main(['--expect-database', 'keyif', '--dry-run'], env)).toBe(2);
    expect(err.mock.calls.flat().join(' ')).toContain('S3_ENDPOINT, S3_ACCESS_KEY_ID, S3_SECRET_ACCESS_KEY, ASSET_PUBLIC_URL');
    await expect(createEnvLightProfileStorage(env)).rejects.toThrow(/production storage settings missing/);
  });
});
