import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { PrivateObjectExistsError } from '../storage/private-storage.service';
import { isLocalHost, localOnlyProblem, main, parseArgs, sha256Hex, type Deps, type RegistryDb, type RegistryRow, type RegistryStorage } from './detector-register';

/** M9-1a §5 / §10: the register CLI's argument, regex and digest checks, the dry run and the write path, without a database. */
const dir = mkdtempSync(join(tmpdir(), 'detector-register-'));
afterAll(() => rmSync(dir, { recursive: true, force: true }));

const ARCHIVE = Buffer.from('fake apple archive, never a real model');
const LABELS = ['chair', 'table', 'ceiling_fan'];
const ENV = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgresql://keyif:secret@localhost:5432/keyif_m9_e2e?schema=public',
  S3_ENDPOINT: 'http://localhost:9000',
  S3_BUCKET: 'keyif-m9',
  S3_ACCESS_KEY_ID: 'asset-key',
  S3_SECRET_ACCESS_KEY: 'asset-secret',
  S3_PRIVATE_BUCKET: 'keyif-m9-e2e-private',
};

function artefact(name: string, overrides: Record<string, unknown> = {}, archive = ARCHIVE) {
  const archivePath = join(dir, `${name}.aar`);
  const sidecarPath = join(dir, `${name}.json`);
  writeFileSync(archivePath, archive);
  writeFileSync(
    sidecarPath,
    JSON.stringify({
      version: 'm42-test.1',
      archiveSha256: sha256Hex(ARCHIVE),
      classOrderSha256: sha256Hex(JSON.stringify(LABELS)),
      labels: LABELS,
      runId: 'run-42',
      trainingExport: 'exports/m42',
      epoch: 42,
      contract: { input_size: '640x640' },
      ...overrides,
    }),
  );
  return [archivePath, sidecarPath] as const;
}

const KEY = 'models/detector/m42-test.1.aar';
const SAME_OBJECT = { bytes: ARCHIVE.length, metadata: { sha256: sha256Hex(ARCHIVE) } };

function harness(rows: RegistryRow[] = [], objects: Record<string, { bytes: number; metadata: Record<string, string> }> = {}) {
  const lines: string[] = [];
  const errors: string[] = [];
  const db = {
    currentDatabase: vi.fn(async () => 'keyif_m9_e2e'),
    findByVersion: vi.fn(async (version: string) => rows.find((r) => r.version === version) ?? null),
    findActive: vi.fn(async () => rows.find((r) => r.active) ?? null),
    insert: vi.fn(async () => undefined),
    activate: vi.fn(async () => undefined),
    deactivate: vi.fn(async () => true),
    close: vi.fn(async () => undefined),
  } satisfies RegistryDb;
  const stored = new Map<string, { bytes: number; metadata: Record<string, string> }>(Object.entries(objects));
  const storage = {
    ensureBucket: vi.fn(async () => undefined),
    put: vi.fn(async (key: string, body: Buffer | Uint8Array, _type: string, options: { metadata?: Record<string, string>; ifNoneMatch?: boolean } = {}) => {
      if (options.ifNoneMatch && stored.has(key)) throw new PrivateObjectExistsError(key);
      stored.set(key, { bytes: body.length, metadata: options.metadata ?? {} });
      return key;
    }),
    head: vi.fn(async (key: string) => {
      const object = stored.get(key);
      return object ? { ...object, contentType: 'application/octet-stream' } : null;
    }),
  } satisfies RegistryStorage;
  const deps: Deps = { openDb: vi.fn(() => db), openStorage: vi.fn(() => storage), out: (l) => lines.push(l), err: (l) => errors.push(l) };
  return { db, storage, stored, deps, lines, errors };
}

describe('parseArgs', () => {
  it('accepts the two forms and a leading -- from pnpm', () => {
    expect(parseArgs(['--', 'm.aar', 'm.json', '--activate', '--yes'])).toEqual({ mode: 'register', archive: 'm.aar', sidecar: 'm.json', activate: true, yes: true, expectDatabase: undefined, localOnly: false });
    expect(parseArgs(['--deactivate', 'm42', '--expect-database', 'keyif'])).toEqual({ mode: 'deactivate', version: 'm42', yes: false, expectDatabase: 'keyif', localOnly: false });
  });

  it('refuses bad usage and versions outside ^[a-z0-9][a-z0-9.-]{0,63}$', () => {
    for (const argv of [[], ['m.aar'], ['m.zip', 'm.json'], ['m.aar', 'm.txt'], ['m.aar', 'm.json', '--force'], ['--deactivate'], ['--deactivate', 'v1', 'm.aar'], ['--deactivate', 'v1', '--activate'], ['--deactivate', 'v1', '--deactivate', 'v2'], ['--expect-database']]) {
      expect(() => parseArgs(argv), argv.join(' ')).toThrow();
    }
    for (const version of ['V1', '-v1', '.v1', 'v_1', 'v/1', '../x', 'a'.repeat(65), 'v 1']) {
      expect(() => parseArgs(['--deactivate', version]), version).toThrow(/version must match/);
    }
    for (const version of ['v', '0', 'm42-2026.10.30', 'a'.repeat(64)]) expect(parseArgs(['--deactivate', version])).toMatchObject({ version });
  });
});

describe('main', () => {
  it('refuses without explicit DATABASE_URL, S3_ENDPOINT and S3_PRIVATE_BUCKET, before opening anything', async () => {
    const [a, s] = artefact('env');
    for (const name of ['DATABASE_URL', 'S3_ENDPOINT', 'S3_PRIVATE_BUCKET'] as const) {
      const h = harness();
      expect(await main([a, s, '--yes'], { ...ENV, [name]: '' }, h.deps)).toBe(1);
      expect(h.errors.join('\n')).toContain(`set ${name} explicitly`);
      expect(h.deps.openDb).not.toHaveBeenCalled();
    }
  });

  it('applies the private-bucket rules: asset bucket refused, production needs its own token', async () => {
    const [a, s] = artefact('rules');
    let h = harness();
    expect(await main([a, s], { ...ENV, S3_PRIVATE_BUCKET: 'keyif-m9' }, h.deps)).toBe(1);
    expect(h.errors.join()).toContain('must not be the public asset bucket');
    h = harness();
    expect(await main([a, s], { ...ENV, NODE_ENV: 'production' }, h.deps)).toBe(1);
    expect(h.errors.join()).toContain('needs its own token in production');
    expect(h.deps.openDb).not.toHaveBeenCalled();
  });

  it('refuses a sidecar whose archiveSha256 is not the archive, a bad version or a wrong class order digest', async () => {
    const cases: [Record<string, unknown>, RegExp][] = [
      [{ archiveSha256: sha256Hex('another archive') }, /does not match the sidecar's archiveSha256/],
      [{ archiveSha256: 'ABC' }, /archiveSha256 must be a lower-case hex sha256/],
      [{ version: 'M42' }, /version must match/],
      [{ version: '../m42' }, /version must match/],
      [{ classOrderSha256: sha256Hex('["table","chair"]') }, /classOrderSha256 is not the sha256 of the label list/],
      [{ labels: ['chair', 'chair'] }, /labels must be unique/],
      [{ epoch: '42' }, /epoch/],
      [{ runId: 'run\u000742' }, /runId must be printable ASCII/],
      [{ trainingExport: 'exports/\u202em42' }, /trainingExport must be printable ASCII/],
      [{ bytes: ARCHIVE.length + 1 }, /the sidecar says/],
      [{ labels: ['chair', 'stuhlü'] }, /labels\.1 must be 1-64 printable ASCII characters/],
    ];
    for (const [overrides, message] of cases) {
      const h = harness();
      const [a, s] = artefact('bad', overrides);
      expect(await main([a, s, '--yes'], ENV, h.deps)).toBe(1);
      expect(h.errors.join('\n')).toMatch(message);
      expect(h.deps.openDb).not.toHaveBeenCalled();
      expect(h.storage.put).not.toHaveBeenCalled();
    }
    const h = harness();
    const [a, s] = artefact('empty', {}, Buffer.alloc(0));
    expect(await main([a, s], ENV, h.deps)).toBe(1);
    expect(h.errors.join()).toMatch(/the archive must be 1 byte to/);
  });

  it('a dry run prints the plan and writes nothing', async () => {
    const h = harness([{ id: '1', version: 'm41', sha256: 'f'.repeat(64), bytes: 10, classOrderSha256: 'e'.repeat(64), computeUnits: null, active: true }]);
    const [a, s] = artefact('dry');
    expect(await main([a, s, '--activate'], ENV, h.deps)).toBe(0);
    const out = h.lines.join('\n');
    expect(out).toContain('localhost:5432/keyif_m9_e2e');
    expect(out).not.toContain('secret');
    expect(out).toContain('active model now: m41');
    expect(out).toContain('plan: upload models/detector/m42-test.1.aar to keyif-m9-e2e-private');
    expect(out).toContain('plan: insert detector_models row m42-test.1 (active)');
    expect(out).toContain('plan: deactivate m41');
    expect(out).toContain('dry run: nothing written');
    // The dry run reads the object (proving the token and the bucket) and writes nothing.
    expect(h.storage.head).toHaveBeenCalledWith(KEY);
    expect(out).toContain(`object ${KEY}: absent`);
    expect(h.storage.put).not.toHaveBeenCalled();
    expect(h.storage.ensureBucket).not.toHaveBeenCalled();
    expect(h.db.insert).not.toHaveBeenCalled();
    expect(h.db.close).toHaveBeenCalled();
  });

  it('--yes uploads, reads the object back and inserts the row (activated with --activate)', async () => {
    const h = harness();
    const [a, s] = artefact('yes');
    expect(await main([a, s, '--activate', '--yes'], ENV, h.deps)).toBe(0);
    expect(h.storage.ensureBucket).toHaveBeenCalled();
    expect(h.storage.put).toHaveBeenCalledWith(KEY, ARCHIVE, 'application/octet-stream', { metadata: { sha256: sha256Hex(ARCHIVE) }, ifNoneMatch: true });
    expect(h.db.insert).toHaveBeenCalledWith(
      {
        version: 'm42-test.1',
        sha256: sha256Hex(ARCHIVE),
        bytes: ARCHIVE.length,
        storageKey: 'models/detector/m42-test.1.aar',
        classOrderSha256: sha256Hex(JSON.stringify(LABELS)),
        computeUnits: null,
        labelsCount: 3,
        runId: 'run-42',
        trainingExport: 'exports/m42',
      },
      true,
    );
  });

  it('production makes no bucket-level call', async () => {
    const h = harness();
    const [a, s] = artefact('prod');
    const prod = { ...ENV, NODE_ENV: 'production', S3_PRIVATE_ACCESS_KEY_ID: 'private-key', S3_PRIVATE_SECRET_ACCESS_KEY: 'private-secret' };
    expect(await main([a, s, '--yes'], prod, h.deps)).toBe(0);
    expect(h.storage.ensureBucket).not.toHaveBeenCalled();
    expect(h.storage.put).toHaveBeenCalled();
    expect(h.deps.openStorage).toHaveBeenCalledWith(expect.objectContaining({ accessKeyId: 'private-key', production: true }));
  });

  it('an object an earlier run left is reused when it is this archive and refused otherwise', async () => {
    let h = harness([], { [KEY]: SAME_OBJECT });
    const [a, s] = artefact('orphan');
    expect(await main([a, s, '--yes'], ENV, h.deps)).toBe(0);
    expect(h.lines.join('\n')).toContain(`plan: reuse ${KEY}`);
    expect(h.storage.put).not.toHaveBeenCalled();
    expect(h.db.insert).toHaveBeenCalled();
    h = harness([], { [KEY]: { bytes: 5, metadata: { sha256: 'a'.repeat(64) } } });
    expect(await main([a, s, '--yes'], ENV, h.deps)).toBe(1);
    expect(h.errors.join()).toContain('already holds other bytes');
    expect(h.db.insert).not.toHaveBeenCalled();
  });

  it('a concurrent upload (412 on If-None-Match) continues only when it stored exactly this archive', async () => {
    const [a, s] = artefact('race');
    for (const [object, code] of [[SAME_OBJECT, 0], [{ bytes: 5, metadata: { sha256: 'a'.repeat(64) } }, 1]] as const) {
      const h = harness();
      // Absent at the dry-run head, present by the time of the put.
      h.storage.head.mockResolvedValueOnce(null);
      h.storage.put.mockImplementationOnce(async (key: string) => {
        h.stored.set(key, object);
        throw new PrivateObjectExistsError(key);
      });
      expect(await main([a, s, '--yes'], ENV, h.deps)).toBe(code);
      expect(h.db.insert).toHaveBeenCalledTimes(code === 0 ? 1 : 0);
    }
  });

  it('an insert that fails after the upload says the object is left without a row and a rerun is safe', async () => {
    const h = harness();
    h.db.insert.mockRejectedValueOnce(new Error('connection lost'));
    const [a, s] = artefact('insert');
    expect(await main([a, s, '--yes'], ENV, h.deps)).toBe(1);
    expect(h.errors.join('\n')).toContain(`the object ${KEY} is stored but no row was written; rerunning the same command is safe`);
    // The rerun reuses the object.
    expect(await main([a, s, '--yes'], ENV, h.deps)).toBe(0);
    expect(h.storage.put).toHaveBeenCalledTimes(1);
  });

  it('writes no row when the uploaded object does not read back', async () => {
    const h = harness();
    h.storage.head.mockResolvedValueOnce(null).mockResolvedValueOnce({ bytes: 1, contentType: undefined, metadata: {} } as never);
    const [a, s] = artefact('readback');
    expect(await main([a, s, '--yes'], ENV, h.deps)).toBe(1);
    expect(h.errors.join()).toContain('no row was written');
    expect(h.db.insert).not.toHaveBeenCalled();
  });

  it('versions are immutable: the same archive is only (re)activated, another archive is refused', async () => {
    const same = { id: '1', version: 'm42-test.1', sha256: sha256Hex(ARCHIVE), bytes: ARCHIVE.length, classOrderSha256: sha256Hex(JSON.stringify(LABELS)), computeUnits: null, active: false };
    let h = harness([same], { [KEY]: SAME_OBJECT });
    const [a, s] = artefact('again');
    expect(await main([a, s, '--yes'], ENV, h.deps)).toBe(0);
    expect(h.lines.join('\n')).toContain('nothing to do');
    expect(await main([a, s, '--activate', '--yes'], ENV, h.deps)).toBe(0);
    expect(h.db.activate).toHaveBeenCalledWith('m42-test.1');
    expect(h.storage.put).not.toHaveBeenCalled();
    h = harness([{ ...same, sha256: 'a'.repeat(64) }]);
    expect(await main([a, s, '--activate', '--yes'], ENV, h.deps)).toBe(1);
    expect(h.errors.join()).toContain('versions are immutable');
    expect(h.db.activate).not.toHaveBeenCalled();
  });

  it('a rollback refuses when the stored object is gone or differs (finding 6)', async () => {
    const same = { id: '1', version: 'm42-test.1', sha256: sha256Hex(ARCHIVE), bytes: ARCHIVE.length, classOrderSha256: sha256Hex(JSON.stringify(LABELS)), computeUnits: null, active: false };
    const [a, s] = artefact('rollback');
    const cases: Record<string, { bytes: number; metadata: Record<string, string> }>[] = [{}, { [KEY]: { bytes: ARCHIVE.length, metadata: { sha256: 'a'.repeat(64) } } }];
    for (const objects of cases) {
      const h = harness([same], objects);
      expect(await main([a, s, '--activate'], ENV, h.deps)).toBe(1);
      expect(h.errors.join()).toMatch(/cannot be activated/);
      expect(h.db.activate).not.toHaveBeenCalled();
    }
  });

  it('M9-1g: computeUnits is optional, validated, printed, stored and immutable with the version', async () => {
    for (const bad of ['ane', 'GPU', 7, '']) {
      const h = harness();
      const [a, s] = artefact('cu-bad', { computeUnits: bad });
      expect(await main([a, s, '--yes'], ENV, h.deps)).toBe(1);
      expect(h.errors.join('\n')).toMatch(/computeUnits/);
      expect(h.deps.openDb).not.toHaveBeenCalled();
    }
    let h = harness();
    const [a, s] = artefact('cu', { computeUnits: 'cpuAndGPU' });
    expect(await main([a, s], ENV, h.deps)).toBe(0);
    expect(h.lines.join('\n')).toContain('computeUnits cpuAndGPU');
    expect(h.db.insert).not.toHaveBeenCalled();
    expect(await main([a, s, '--activate', '--yes'], ENV, h.deps)).toBe(0);
    expect(h.db.insert).toHaveBeenCalledWith(expect.objectContaining({ computeUnits: 'cpuAndGPU' }), true);
    // A registered row without (or with other) units is another artefact: versions are immutable.
    const row = { id: '1', version: 'm42-test.1', sha256: sha256Hex(ARCHIVE), bytes: ARCHIVE.length, classOrderSha256: sha256Hex(JSON.stringify(LABELS)), active: false };
    for (const computeUnits of [null, 'all']) {
      h = harness([{ ...row, computeUnits }], { [KEY]: SAME_OBJECT });
      expect(await main([a, s, '--activate', '--yes'], ENV, h.deps)).toBe(1);
      expect(h.errors.join()).toContain('versions are immutable');
    }
    h = harness([{ ...row, computeUnits: 'cpuAndGPU' }], { [KEY]: SAME_OBJECT });
    expect(await main([a, s, '--activate', '--yes'], ENV, h.deps)).toBe(0);
    expect(h.db.activate).toHaveBeenCalledWith('m42-test.1');
  });

  it('--activate-version is the rollback without the archive on disk: dry run, --yes, and the object check', async () => {
    const row = { id: '1', version: 'm42-test.1', sha256: sha256Hex(ARCHIVE), bytes: ARCHIVE.length, classOrderSha256: sha256Hex(JSON.stringify(LABELS)), computeUnits: null, active: false };
    const current = { ...row, id: '2', version: 'm43', active: true };
    let h = harness([row, current], { [KEY]: SAME_OBJECT });
    expect(await main(['--activate-version', 'm42-test.1'], ENV, h.deps)).toBe(0);
    expect(h.lines.join('\n')).toContain('plan: deactivate m43; activate m42-test.1');
    expect(h.lines.join('\n')).toContain('dry run: nothing written');
    expect(h.db.activate).not.toHaveBeenCalled();
    expect(await main(['--activate-version', 'm42-test.1', '--yes'], ENV, h.deps)).toBe(0);
    expect(h.db.activate).toHaveBeenCalledWith('m42-test.1');
    expect(h.storage.put).not.toHaveBeenCalled();
    const badObjects: Record<string, { bytes: number; metadata: Record<string, string> }>[] = [{}, { [KEY]: { bytes: ARCHIVE.length, metadata: { sha256: 'a'.repeat(64) } } }];
    for (const objects of badObjects) {
      h = harness([row], objects);
      expect(await main(['--activate-version', 'm42-test.1', '--yes'], ENV, h.deps)).toBe(1);
      expect(h.errors.join()).toMatch(/cannot be activated/);
      expect(h.db.activate).not.toHaveBeenCalled();
    }
    h = harness([row]);
    expect(await main(['--activate-version', 'nope', '--yes'], ENV, h.deps)).toBe(1);
    expect(h.errors.join()).toContain('nope is not registered');
    h = harness([{ ...row, active: true }]);
    expect(await main(['--activate-version', 'm42-test.1', '--yes'], ENV, h.deps)).toBe(0);
    expect(h.lines.join('\n')).toContain('already active');
    expect(() => parseArgs(['--activate-version', 'm1', '--deactivate', 'm2'])).toThrow(/exclude/);
    expect(() => parseArgs(['--activate-version', 'm1', 'a.aar', 'a.json'])).toThrow();
  });

  it('--local-only refuses a database or storage endpoint that is not this machine, before opening anything', async () => {
    const [a, s] = artefact('local');
    let h = harness();
    expect(await main([a, s, '--local-only'], ENV, h.deps)).toBe(0);
    expect(await main([a, s, '--local-only'], { ...ENV, DATABASE_URL: 'postgresql://u:p@db.example.com:5432/keyif?schema=public' }, h.deps)).toBe(1);
    expect(h.errors.join()).toContain('DATABASE_URL host "db.example.com" is not this machine');
    h = harness();
    expect(await main([a, s, '--local-only'], { ...ENV, S3_ENDPOINT: 'https://abc.r2.cloudflarestorage.com' }, h.deps)).toBe(1);
    expect(h.errors.join()).toContain('S3_ENDPOINT host "abc.r2.cloudflarestorage.com" is not this machine');
    expect(h.deps.openDb).not.toHaveBeenCalled();
    // Without the flag the CLI keeps working for the live path.
    expect(await main([a, s], { ...ENV, S3_ENDPOINT: 'https://abc.r2.cloudflarestorage.com' }, harness().deps)).toBe(0);
  });

  it('isLocalHost: loopback and the machine\'s own name only', () => {
    for (const host of ['localhost', 'LOCALHOST', '127.0.0.1', '127.1.2.3', '[::1]', 'ulass-macbook-pro.local', 'ulass-macbook-pro']) {
      expect(isLocalHost(host, 'ulass-macbook-pro.local'), host).toBe(true);
    }
    for (const host of ['ai-server.local', '192.168.1.107', '10.0.0.5', '127.0.0.1.evil.com', 'localhost.evil.com', 'r2.example.com', '0.0.0.0']) {
      expect(isLocalHost(host, 'ulass-macbook-pro.local'), host).toBe(false);
    }
    expect(localOnlyProblem('postgresql://u@localhost/x', 'http://127.0.0.1:9000', 'm')).toBeNull();
    expect(localOnlyProblem('postgresql://u@localhost/x', 'not a url', 'm')).toContain('(unparsable)');
  });

  it('--deactivate: dry run, --yes, unknown and already inactive versions', async () => {
    const h = harness([{ id: '1', version: 'm42', sha256: 'f'.repeat(64), bytes: 10, classOrderSha256: 'e'.repeat(64), computeUnits: null, active: true }, { id: '2', version: 'm41', sha256: 'f'.repeat(64), bytes: 10, classOrderSha256: 'e'.repeat(64), computeUnits: null, active: false }]);
    expect(await main(['--deactivate', 'm42'], ENV, h.deps)).toBe(0);
    expect(h.db.deactivate).not.toHaveBeenCalled();
    expect(h.lines.join('\n')).toContain('dry run: nothing written');
    expect(await main(['--deactivate', 'm42', '--yes'], ENV, h.deps)).toBe(0);
    expect(h.db.deactivate).toHaveBeenCalledWith('m42');
    expect(await main(['--deactivate', 'm41', '--yes'], ENV, h.deps)).toBe(0);
    expect(h.lines.join('\n')).toContain('m41 is already inactive');
    expect(await main(['--deactivate', 'm40', '--yes'], ENV, h.deps)).toBe(1);
    expect(h.errors.join()).toContain('m40 is not registered');
    expect(h.db.deactivate).toHaveBeenCalledTimes(1);
  });

  it('--expect-database refuses another database', async () => {
    const h = harness();
    expect(await main(['--deactivate', 'm42', '--expect-database', 'keyif', '--yes'], ENV, h.deps)).toBe(1);
    expect(h.errors.join()).toContain('connected to database "keyif_m9_e2e", expected "keyif"');
    expect(h.db.close).toHaveBeenCalled();
  });

  it('usage errors exit 2', async () => {
    const h = harness();
    expect(await main(['--nope'], ENV, h.deps)).toBe(2);
    expect(h.errors.join()).toContain('usage:');
  });
});
