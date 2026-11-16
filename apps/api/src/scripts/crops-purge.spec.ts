import { describe, expect, it, vi } from 'vitest';
import { main, parseArgs, UsageError, type Deps } from './crops-purge';

const ROOM = '0198f1a2-3b4c-7d5e-8f60-123456789abc';
const ENV = { DATABASE_URL: 'postgres://u:p@localhost:5432/keyif_m9', S3_ENDPOINT: 'http://localhost:9000', S3_PRIVATE_BUCKET: 'keyif-m9-private', S3_ACCESS_KEY_ID: 'k', S3_SECRET_ACCESS_KEY: 's' };

function deps(database = 'keyif_m9') {
  const service = { purgeRoom: vi.fn(async () => 2), purgeAll: vi.fn(async () => 5), sweep: vi.fn(async () => ({ removed: 3, failed: 0 })) };
  const db = { currentDatabase: vi.fn(async () => database), roomOwner: vi.fn(async () => 'owner'), countRows: vi.fn(async () => 5), countRowsOfRoom: vi.fn(async () => 2), close: vi.fn(async () => undefined) };
  const lines: string[] = [];
  const errors: string[] = [];
  const d: Deps = { open: () => ({ db, service }), out: (l) => lines.push(l), err: (l) => errors.push(l) };
  return { d, service, db, lines, errors };
}

describe('crops-purge', () => {
  it('needs exactly one mode and a UUID room', () => {
    expect(parseArgs(['--room', ROOM, '--yes', '--expect-database', 'keyif_m9'])).toEqual({ mode: 'room', roomId: ROOM, yes: true, expectDatabase: 'keyif_m9' });
    expect(parseArgs(['--', '--sweep', '--expect-database', 'keyif_m9'])).toMatchObject({ mode: 'sweep', yes: false });
    for (const mode of [['--all'], ['--sweep'], ['--room', ROOM]]) expect(() => parseArgs(mode)).toThrow('--expect-database NAME is required');
    for (const bad of [[], ['--all', '--sweep'], ['--room', 'x'], ['--room'], ['--nope']].map((a) => [...a, '--expect-database', 'd'])) expect(() => parseArgs(bad)).toThrow(UsageError);
  });
  it('is a dry run without --yes', async () => {
    const x = deps();
    expect(await main(['--all', '--expect-database', 'keyif_m9'], ENV, x.d)).toBe(0);
    expect(x.service.purgeAll).not.toHaveBeenCalled();
    expect(x.lines.join('\n')).toContain('dry run');
  });
  it('refuses another database than --expect-database and a missing explicit setting', async () => {
    const x = deps('keyif_mobile');
    expect(await main(['--all', '--yes', '--expect-database', 'keyif_m9'], ENV, x.d)).toBe(1);
    expect(x.service.purgeAll).not.toHaveBeenCalled();
    expect(await main(['--all', '--expect-database', 'keyif_m9'], { ...ENV, S3_PRIVATE_BUCKET: '' }, deps().d)).toBe(1);
  });
  it('applies the chosen mode with --yes', async () => {
    const x = deps();
    expect(await main(['--room', ROOM, '--yes', '--expect-database', 'keyif_m9'], ENV, x.d)).toBe(0);
    expect(x.service.purgeRoom).toHaveBeenCalledWith('owner', ROOM);
    expect(await main(['--sweep', '--yes', '--expect-database', 'keyif_m9'], ENV, x.d)).toBe(0);
    expect(x.service.sweep).toHaveBeenCalled();
    expect(x.db.close).toHaveBeenCalledTimes(2);
  });
});
