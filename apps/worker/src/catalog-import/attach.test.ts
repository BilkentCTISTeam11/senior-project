import type pg from 'pg';
import { describe, expect, it, vi } from 'vitest';
import { planFamilyAttach, attachPlanExitCode } from '@keyif/catalog-manifest/family-attach';
import { synthAttach } from '../../../../packages/catalog-manifest/src/testing/attach-synthetic';
import { applyAttach, attachSummary, preflightChunkObjects } from './attach.js';
import type { ImportTarget } from './profile.js';

const synth = synthAttach([
  { members: 3, wave: 'seeded' },
  { members: 2, wave: 'new', category: 'wall' },
]);
const plan = planFamilyAttach(synth.input);
const target = {
  profile: 'e2e',
  database: 'x',
  publicUrl: 'http://localhost:9000/b/',
} as unknown as ImportTarget;
const base = { ...synth.input, snapshot: undefined };
const noClient = {
  query: async () => {
    throw new Error('no database access expected');
  },
} as unknown as pg.Client;

describe('attachSummary', () => {
  it('prints the G-R1 figures, the chunks and the canary, and lists BLOCK/CONFLICT members as issues', () => {
    const s = attachSummary(plan);
    expect(s.planSha256).toBe(plan.planSha256);
    expect(s.objects).toBe(plan.uploadPlan.length);
    expect(s.bytes).toBe(plan.uploadPlan.reduce((n, o) => n + o.bytes, 0));
    expect(s.chunks.map((c) => [c.wave, c.canary, c.families, c.created])).toEqual([
      ['seeded', true, 1, 2],
      ['new', false, 1, 1],
    ]);
    expect(s.canary.wave).toBe('seeded');
    expect(s.issues).toEqual([]);
    expect(attachPlanExitCode(plan)).toBe(0);
  });
});

describe('preflightChunkObjects (B3)', () => {
  const families = plan.families.filter((f) => f.chunk === 0);
  const wanted = families.flatMap((f) =>
    f.members
      .filter((m) => m.class === 'CREATE')
      .flatMap((m) => [
        m.desired!.objectKeys.primary,
        m.desired!.objectKeys.mobile,
        ...m.desired!.objectKeys.images,
      ]),
  );

  it('HEADs the primary and mobile GLB and every image of every CREATE member of the chunk, through the public URL (B3, R4)', async () => {
    const seen: string[] = [];
    const n = await preflightChunkObjects(
      families,
      plan.uploadPlan,
      'http://localhost:9000/b/',
      async (i) => {
        seen.push(i.url);
        return { status: 200, bytes: i.bytes };
      },
    );
    expect(n).toBe(wanted.length);
    expect(seen.sort()).toEqual(wanted.map((k) => `http://localhost:9000/b/${k}`).sort());
  });

  it.each([
    ['a miss (404)', async (i: { bytes: number }) => ({ status: 404, bytes: i.bytes })],
    ['a length mismatch', async (i: { bytes: number }) => ({ status: 200, bytes: i.bytes + 1 })],
    [
      'a failing request',
      async () => {
        throw new Error('http_timeout');
      },
    ],
  ])('stops on %s', async (_name, verify) => {
    await expect(
      preflightChunkObjects(families, plan.uploadPlan, 'http://x', verify),
    ).rejects.toThrow('public_object_preflight_failed');
  });

  it.each([
    ['status 404 bytes 0/', async () => ({ status: 404, bytes: 0 }), true],
    [
      'error http_timeout',
      async () => {
        throw new Error('http_timeout');
      },
      false,
    ],
  ])(
    'names the first failing object on stderr and as the cause (%s), code unchanged (CV2-05f3)',
    async (reason, verify, withBytes) => {
      const write = vi.spyOn(process.stderr, 'write').mockImplementation(() => true);
      try {
        const error = await preflightChunkObjects(
          families,
          plan.uploadPlan,
          'http://x',
          verify,
        ).catch((e: Error) => e);
        expect((error as Error).message).toBe('public_object_preflight_failed');
        const cause = (error as Error).cause as { key: string; reason: string };
        expect(wanted).toContain(cause.key);
        const bytes = plan.uploadPlan.find((o) => o.key === cause.key)!.bytes;
        expect(cause.reason).toBe(withBytes ? `${reason}${bytes}` : reason);
        expect(write).toHaveBeenCalledTimes(1);
        expect(write).toHaveBeenCalledWith(
          `public preflight: first failure ${cause.key} ${cause.reason}\n`,
        );
      } finally {
        write.mockRestore();
      }
    },
  );

  it('stops when an object is not in the upload plan (a plan and its chunk always agree)', async () => {
    await expect(
      preflightChunkObjects(families, [], 'http://x', async (i) => ({
        status: 200,
        bytes: i.bytes,
      })),
    ).rejects.toThrow('public_object_preflight_failed');
  });

  it('checks nothing for a chunk without CREATE members', async () => {
    const none = plan.families.map((f) => ({
      ...f,
      members: f.members.map((m) => ({ ...m, class: 'NOOP' as const })),
    }));
    expect(
      await preflightChunkObjects(none, plan.uploadPlan, 'http://x', async () => {
        throw new Error('unreachable');
      }),
    ).toBe(0);
  });
});

describe('applyAttach argument checks (before any database access)', () => {
  const good = {
    base,
    target,
    planSha256: 'a'.repeat(64),
    yes: true,
    toolCommit: 'abcdef1',
    staged: {},
  };
  it('needs --yes, a 64-hex digest and a tool commit', async () => {
    await expect(applyAttach(noClient, { ...good, yes: false })).rejects.toThrow(
      'mutation_ack_required',
    );
    await expect(applyAttach(noClient, { ...good, planSha256: 'abc' })).rejects.toThrow(
      'mutation_ack_required',
    );
    await expect(applyAttach(noClient, { ...good, toolCommit: 'zz' })).rejects.toThrow(
      'mutation_ack_required',
    );
  });
  it('--max-chunks must be a positive integer', async () => {
    for (const maxChunks of [0, -1, 1.5, Number.NaN])
      await expect(applyAttach(noClient, { ...good, maxChunks })).rejects.toThrow(
        'invalid_arguments',
      );
  });
});
