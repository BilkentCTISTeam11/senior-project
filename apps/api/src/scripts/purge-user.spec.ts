import { describe, expect, it, vi } from 'vitest';
import { isLocalEndpoint, main, parseArgs, resolveTarget, UsageError, type Deps } from './purge-user';

const USER = '0198f1a2-3b4c-7d5e-8f60-123456789abc';
const ROOM = '0198f1a2-3b4c-7d5e-8f60-123456789abd';
const ENV = {
  DATABASE_URL: 'postgres://u:p@localhost:5432/keyif_m9', S3_ENDPOINT: 'http://localhost:9000', S3_BUCKET: 'keyif-m9', S3_PRIVATE_BUCKET: 'keyif-m9-private',
  S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's',
};
const done = { purge: 'done' as const, crops: 3, generated: { objects: 2, cleared: 2, kept: 1, failed: 0 } };

function deps(database = 'keyif_m9', result: { purge: 'done' | 'pending'; crops: number; generated: typeof done.generated } = done) {
  const service = { purgeObjectData: vi.fn(async () => result) };
  const db = { currentDatabase: vi.fn(async () => database), owns: vi.fn(async () => true), counts: vi.fn(async () => ({ cropRows: 3, roomsWithModels: 2, summaries: 1, surfaceRuns: 4 })), purgeSummaries: vi.fn(async () => undefined), close: vi.fn(async () => undefined) };
  const lines: string[] = [];
  const errors: string[] = [];
  const d: Deps = { open: () => ({ db, service }), out: (l) => lines.push(l), err: (l) => errors.push(l) };
  return { d, service, db, lines, errors };
}
const args = (...extra: string[]) => ['--user', USER, '--expect-database', 'keyif_m9', '--expect-bucket', 'keyif-m9', '--expect-private-bucket', 'keyif-m9-private', ...extra];

describe('purge-user', () => {
  it('needs a UUID user, an optional UUID room and --expect-database', () => {
    expect(parseArgs([...args('--room', ROOM, '--yes')])).toEqual({ userId: USER, roomId: ROOM, yes: true, expectDatabase: 'keyif_m9', expectBucket: 'keyif-m9', expectPrivateBucket: 'keyif-m9-private', allowRemote: false });
    expect(parseArgs(['--', ...args()])).toMatchObject({ userId: USER, yes: false });
    for (const bad of [[], ['--user', USER], ['--expect-database', 'd'], ['--user', USER, '--expect-database', 'd'], ['--user', USER, '--expect-database', 'd', '--expect-bucket', 'b'], ['--user', 'x', '--expect-database', 'd'], ['--user', '../x', '--expect-database', 'd'], [...args('--room', 'x')], [...args('--nope')], ['--user']]) {
      expect(() => parseArgs(bad)).toThrow(UsageError);
    }
  });

  it('is a dry run without --yes: counts only, nothing purged', async () => {
    const x = deps();
    expect(await main(args(), ENV, x.d)).toBe(0);
    expect(x.service.purgeObjectData).not.toHaveBeenCalled();
    expect(x.lines.join('\n')).toContain('dry run');
    expect(x.lines.join('\n')).not.toContain(USER);
  });

  it('refuses another database, a missing explicit setting and an unknown account or room', async () => {
    const wrong = deps('keyif_mobile');
    expect(await main(args('--yes'), ENV, wrong.d)).toBe(1);
    expect(wrong.service.purgeObjectData).not.toHaveBeenCalled();
    expect(await main(args(), { ...ENV, S3_BUCKET: '' }, deps().d)).toBe(1);
    expect(await main(args(), { ...ENV, S3_PRIVATE_BUCKET: 'keyif-m9' }, deps().d)).toBe(1); // the same bucket twice
    const unknown = deps();
    unknown.db.owns.mockResolvedValueOnce(false);
    expect(await main(args('--yes'), ENV, unknown.d)).toBe(1);
    expect(unknown.service.purgeObjectData).not.toHaveBeenCalled();
  });

  it('refuses buckets that differ from the expected ones and a remote endpoint without --allow-remote', async () => {
    const x = deps();
    expect(await main(['--user', USER, '--expect-database', 'keyif_m9', '--expect-bucket', 'other', '--expect-private-bucket', 'keyif-m9-private', '--yes'], ENV, x.d)).toBe(1);
    expect(await main(['--user', USER, '--expect-database', 'keyif_m9', '--expect-bucket', 'keyif-m9', '--expect-private-bucket', 'x', '--yes'], ENV, x.d)).toBe(1);
    const remote = { ...ENV, S3_ENDPOINT: 'https://abc.r2.cloudflarestorage.com' };
    expect(await main(args('--yes'), remote, x.d)).toBe(1);
    expect(x.service.purgeObjectData).not.toHaveBeenCalled();
    expect(await main(args('--yes', '--allow-remote'), remote, x.d)).toBe(0);
    expect(x.service.purgeObjectData).toHaveBeenCalledTimes(1);
  });

  it('isLocalEndpoint: localhost, loopback and this machine only', () => {
    for (const ok of ['http://localhost:9000', 'http://127.0.0.1:9000', 'http://[::1]:9000']) expect(isLocalEndpoint(ok), ok).toBe(true);
    for (const bad of ['https://x.r2.cloudflarestorage.com', 'http://10.0.0.5:9000', 'http://other-machine.local:9000', 'not a url']) expect(isLocalEndpoint(bad), bad).toBe(false);
  });

  it('applies the purge with --yes (account or one room) and exits 0 on done', async () => {
    const x = deps();
    expect(await main(args('--yes'), ENV, x.d)).toBe(0);
    expect(x.service.purgeObjectData).toHaveBeenLastCalledWith(USER, undefined);
    expect(await main(args('--room', ROOM, '--yes'), ENV, x.d)).toBe(0);
    expect(x.service.purgeObjectData).toHaveBeenLastCalledWith(USER, ROOM);
    expect(x.db.close).toHaveBeenCalledTimes(2);
    expect(x.lines.join('\n')).toContain('done: 3 crop rows removed; models: 2 objects deleted, 2 fields cleared, 1 kept, 0 failed');
  });

  it('N7: --yes also purges the detection summaries and their proposal copies (account or one room); a dry run does not', async () => {
    const x = deps();
    await main(args(), ENV, x.d);
    expect(x.db.purgeSummaries).not.toHaveBeenCalled();
    expect(x.lines.join('\n')).toContain('1 detection summaries and 4 match runs with surface rows');
    await main(args('--yes'), ENV, x.d);
    expect(x.db.purgeSummaries).toHaveBeenLastCalledWith(USER, undefined);
    await main(args('--room', ROOM, '--yes'), ENV, x.d);
    expect(x.db.purgeSummaries).toHaveBeenLastCalledWith(USER, ROOM);
  });

  it('exits 1 on pending so a script retries, and says so', async () => {
    const x = deps('keyif_m9', { ...done, purge: 'pending', generated: { ...done.generated, failed: 1 } });
    expect(await main(args('--yes'), ENV, x.d)).toBe(1);
    expect(x.errors.join('\n')).toContain('run again');
  });

  it('resolveTarget passes endpoint and both buckets through', () => {
    const t = resolveTarget(ENV);
    expect(t).toMatchObject({ asset: { bucket: 'keyif-m9', endpoint: 'http://localhost:9000' }, private: { bucket: 'keyif-m9-private' } });
  });
});
