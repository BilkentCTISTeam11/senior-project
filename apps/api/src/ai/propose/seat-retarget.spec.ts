import { emptyScene } from '@keyif/scene-schema';
import type { LayoutInput, LayoutRelations, LayoutResult, LivingPairChange } from '@keyif/scene-engine';
import { describe, expect, it } from 'vitest';
import { retargetSeats, type SeatRetargetEngine, type SeatRetargetLog, type SeatSolve } from './seat-retarget';

/** AI-18 EXT (rev 2 item 6): the keep rules of `retargetSeats`, with a stub engine (the real one is covered by pipeline.spec). */
const relations = (tag: string): LayoutRelations => ({ items: [{ item: tag }], zones: [] });
const input = (tag: string, essential = false): LayoutInput => ({
  room: {} as never, scene: emptyScene('s'), products: new Map(), fixtures: new Map(),
  requests: [{ itemId: 'sofa', productId: 'p', variantId: null, assetVersion: 1, anchor: 'FLOOR', ...(essential ? { priority: 1, essential: true } : {}) }],
  relations: relations(tag),
});
const result = (placed: string[]): LayoutResult => ({
  placed: placed.map((id) => ({ id })), scene: { ...emptyScene('s'), items: [] },
} as unknown as LayoutResult);
const solveOf = (tag: string, placed = ['sofa', 'tv'], essential = false): SeatSolve => ({ solverInput: input(tag, essential), result: result(placed) });
const change = (option: LivingPairChange['option'], seat = 'sofa'): LivingPairChange => ({ tv: 'tv', seat, option, tvWall: { from: 0, to: 0 } });

interface Stub {
  pair?: LivingPairChange[];
  ext?: LivingPairChange[];
  /** Viewing ok per relations tag, or per `tag/seat`. */
  ok: Record<string, boolean>;
  /** Satisfied cohesion predicates per relations tag. */
  cohesion: Record<string, number>;
  /** Placed items per relations tag. */
  placed?: Record<string, string[]>;
}
function run(stub: Stub, options: { canSolve?: boolean | (() => boolean); noFloat?: boolean; essential?: boolean } = {}) {
  const tagOf = (i: LayoutInput) => String((i.relations as LayoutRelations).items[0]!.item);
  const engine: SeatRetargetEngine = {
    livingPairRetarget: ((_: unknown) => ({ relations: relations('A'), changes: stub.pair ?? [] })) as never,
    floatingSeatRetarget: options.noFloat ? undefined : (((i: LayoutInput) => ({ relations: relations(`${tagOf(i)}+E`), changes: stub.ext ?? [] })) as never),
    viewingOf: ((i: LayoutInput, _scene: unknown, seat: string) => ({ gapM: 2, angleRad: 0, ok: stub.ok[`${tagOf(i)}/${seat}`] ?? stub.ok[tagOf(i)] ?? false })) as never,
    groupCohesion: ((i: LayoutInput, _scene: unknown, judged: { item: string }[]) => {
      cohesionArgs.push(`${tagOf(i)}:${judged[0]!.item}`);
      return { groups: 1, predicates: 4, satisfied: stub.cohesion[tagOf(i)] ?? 0, meanShare: 0 };
    }) as never,
  };
  const solved: string[] = [];
  const cohesionArgs: string[] = [];
  const log: SeatRetargetLog = {};
  const promise = retargetSeats(solveOf('plain', ['sofa', 'tv'], options.essential), relations('plain'), {
    solve: async (i) => {
      solved.push(tagOf(i));
      return { solverInput: { ...i, requests: input('x', options.essential).requests }, result: result(stub.placed?.[tagOf(i)] ?? ['sofa', 'tv']) };
    },
    canSolve: typeof options.canSolve === 'function' ? options.canSolve : () => (options.canSolve as boolean | undefined) ?? true,
    keep: (next, current) => next.result.placed.length > current.result.placed.length,
    locked: new Set(),
    engine,
  }, log);
  return promise.then((out) => ({ out, solved, log, cohesionArgs, tag: tagOf(out.solverInput) }));
}

describe('AI-18 retargetSeats', () => {
  it('EXT kept: in the band, nothing lost, cohesion up; retargeted lists it', async () => {
    const { out, solved, log, tag } = await run({ ext: [change('e')], ok: { 'plain+E': true }, cohesion: { plain: 2, 'plain+E': 3 } });
    expect(solved).toEqual(['plain+E']);
    expect(tag).toBe('plain+E');
    expect(out.retargeted).toEqual([change('e')]);
    expect(log).toEqual({ ext: 'kept' });
  });

  it('A then EXT: both changes must hold on the floated solve, and both are reported', async () => {
    const kept = await run({ pair: [change('c')], ext: [change('e')], ok: { A: true, 'A+E': true }, cohesion: { A: 2, 'A+E': 3 } });
    expect(kept.solved).toEqual(['A', 'A+E']);
    expect(kept.out.retargeted.map((c) => c.option)).toEqual(['c', 'e']);
    expect(kept.log).toEqual({ a: 'kept', ext: 'kept' });
    // Cohesion is judged with the kept input's relations (the A relations) on both scenes.
    expect(kept.cohesionArgs.sort()).toEqual(['A+E:A', 'A:A']);
  });

  it('review S3: EXT rejected when the kept A pair is no longer in the band on the floated solve', async () => {
    const out = await run({ pair: [change('c')], ext: [change('e', 'arm')], ok: { A: true, 'A+E/arm': true, 'A+E/sofa': false }, cohesion: { 'A+E': 4 } });
    expect(out.tag).toBe('A');
    expect(out.out.retargeted.map((c) => c.option)).toEqual(['c']);
    expect(out.log).toEqual({ a: 'kept', ext: 'rejected' });
  });

  it('review S3: the time floor is asked before each extra solve (A runs, then no time for EXT)', async () => {
    let asked = 0;
    const out = await run({ pair: [change('c')], ext: [change('e')], ok: { A: true, 'A+E': true }, cohesion: { 'A+E': 4 } }, { canSolve: () => ++asked === 1 });
    expect(asked).toBe(2);
    expect(out.solved).toEqual(['A']);
    expect(out.log).toEqual({ a: 'kept' });
  });

  it('EXT rejected when cohesion does not strictly increase, an item is lost, or it is not in the band', async () => {
    const equal = await run({ ext: [change('e')], ok: { 'plain+E': true }, cohesion: { plain: 3, 'plain+E': 3 } });
    expect(equal.tag).toBe('plain');
    expect(equal.out.retargeted).toEqual([]);
    expect(equal.log).toEqual({ ext: 'rejected' });
    const fewer = await run({ ext: [change('e')], ok: { 'plain+E': true }, cohesion: { 'plain+E': 4 }, placed: { 'plain+E': ['tv'] } });
    expect(fewer.tag).toBe('plain');
    const away = await run({ ext: [change('e')], ok: { 'plain+E': false }, cohesion: { 'plain+E': 4 } });
    expect(away.tag).toBe('plain');
  });

  it('EXT rejected when it loses an essential the kept solve placed, even at an equal count', async () => {
    const lost = await run({ ext: [change('e')], ok: { 'plain+E': true }, cohesion: { 'plain+E': 4 }, placed: { 'plain+E': ['tv', 'lamp'] } }, { essential: true });
    expect(lost.tag).toBe('plain');
    expect(lost.log).toEqual({ ext: 'rejected' });
  });

  it('no extra solve below the time floor, or with an engine without floatingSeatRetarget', async () => {
    const floor = await run({ pair: [change('c')], ext: [change('e')], ok: { A: true, 'A+E': true }, cohesion: { 'A+E': 4 } }, { canSolve: false });
    expect(floor.solved).toEqual([]);
    expect(floor.tag).toBe('plain');
    const old = await run({ ext: [change('e')], ok: { 'plain+E': true }, cohesion: { 'plain+E': 4 } }, { noFloat: true });
    expect(old.solved).toEqual([]);
  });
});
