import { describe, expect, it } from 'vitest';
import { PERF_PARTITION_RUNS, perfPartitionId, perfSeedGate } from './perf-kitchen';

describe('perf design gate (dev seed, opt-in)', () => {
  const local = 'postgresql://keyif:x@localhost:5432/keyif_cv3?schema=public';

  it('is skipped without CV3_PERF_SEED=1 and says how to enable it', () => {
    const gate = perfSeedGate({ PERF_PASSWORD: 'p' }, local);
    expect(gate).toMatchObject({ run: false });
    expect(gate.run === false && gate.message).toMatch(/set CV3_PERF_SEED=1 and PERF_PASSWORD=<password>/);
  });

  it('needs PERF_PASSWORD (no default)', () => {
    expect(() => perfSeedGate({ CV3_PERF_SEED: '1' }, local)).toThrow(/needs PERF_PASSWORD/);
    expect(() => perfSeedGate({ CV3_PERF_SEED: '1', PERF_PASSWORD: '  ' }, local)).toThrow(/needs PERF_PASSWORD/);
  });

  it('runs only on a local keyif_cv3* database on port 5432', () => {
    const env = { CV3_PERF_SEED: '1', PERF_PASSWORD: 'secret-pw' };
    expect(perfSeedGate(env, local)).toEqual({ run: true, password: 'secret-pw' });
    expect(perfSeedGate(env, 'postgresql://k:x@127.0.0.1:5432/keyif_cv3_e2e')).toMatchObject({ run: true });
    for (const url of [
      'postgresql://k:x@127.0.0.1:5433/keyif_cv3', // the tunnel port of the live database
      'postgresql://k:x@localhost:5432/keyif', // live's name
      'postgresql://k:x@db.example.com:5432/keyif_cv3',
      'not a url',
    ])
      expect(() => perfSeedGate(env, url), url).toThrow(/^perf design: (refused|DATABASE_URL)/);
    expect(() => perfSeedGate(env, 'postgresql://k:x@localhost:5433/keyif_cv3')).not.toThrow(/secret-pw/);
    // 03b security review 2: query parameters the driver would honour over the authority are refused.
    for (const url of [
      'postgresql://k:x@localhost:5432/keyif_cv3x?host=live-db.internal&port=5432',
      'postgresql://k:x@localhost:5432/keyif_cv3?port=5433',
      'postgresql://k:x@localhost:5432/keyif_cv3?hostaddr=10.0.0.5',
      'postgresql://k:x@localhost:5432/keyif_cv3?schema=public&HOST=db.example.com',
      'postgresql://k:x@localhost:5432/keyif_cv3?dbname=keyif',
    ])
      expect(() => perfSeedGate(env, url), url).toThrow(/^perf design: refused/);
    expect(perfSeedGate(env, 'postgresql://k:x@localhost:5432/keyif_cv3?schema=public')).toMatchObject({ run: true });
  });
});

describe('perf partition lookup (CV3-03d review n4)', () => {
  const room = (structures: unknown[]) => ({
    schemaVersion: 1, source: 'CONFIGURATOR_RECT', originClass: 'C', floorPolygon: [[0, 0], [4, 0], [4, 3.2], [0, 3.2]], ceilingHeight: 2.6,
    openings: [], capturedObjects: [], raisedAreas: [], ceilingAreas: [], structures,
  });
  const moved = { id: 's-1', kind: 'WALL', shape: 'RECT', x: 2.7, z: 1.2, width: 1.6, depth: 0.1, rotationY: 1 };
  const other = { id: 's-2', kind: 'WALL', shape: 'RECT', x: 1, z: 1, width: 1.6, depth: 0.1, rotationY: 0 };

  it('prefers the structure the stored partition run names, and finds a moved or turned partition by its size', () => {
    const stored = { schemaVersion: 1, roomId: 'r', items: [], kitchenRuns: [{ id: PERF_PARTITION_RUNS.base, kind: 'BASE', wall: { structureId: 's-2', side: 'B' } }] };
    expect(perfPartitionId(room([moved, other]), stored)).toBe('s-2');
    expect(perfPartitionId(room([moved]), stored)).toBe('s-1');
    expect(perfPartitionId(room([moved]))).toBe('s-1');
    expect(perfPartitionId(room([{ ...moved, width: 2 }]))).toBeNull();
  });
});
