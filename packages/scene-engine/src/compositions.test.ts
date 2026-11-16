import { describe, expect, it } from 'vitest';
import type { Composition, CompositionModule, ModularSystemRevPayload } from '@keyif/scene-schema';
import {
  appendModule,
  chainOrder,
  compositionBounds,
  compositionReport,
  connectorsMate,
  diffForReconfigure,
  effectiveFinish,
  layoutComposition,
  modularCatalogOf,
  modularMappingKey,
  normaliseAngle,
  normaliseComposition,
  presetToComposition,
  removeModule,
  selfOverlaps,
  setModuleFinish,
  defaultConnectors,
  structuralCompositionIssues,
  swapFinish,
  validateModularRevPayload,
} from './compositions';
import {
  BAGLEY_MODULES,
  bagley,
  bagleyMapping,
  catalogOf,
  compositionOf,
  membersOf,
  moduleDef,
  revisionOf,
  sceneOf,
  straightModules,
} from './compositionTestKit';

const HALF_PI = Math.PI / 2;
const counter = (prefix = 'id') => {
  let n = 0;
  return () => `${prefix}${n++}`;
};

/**
 * MOD-0 join tests A–G (MOD-0-survey.md), footprints from MOD-0-survey.json. Expected positions are the output of the
 * `tools/modular-survey/joins.py` solver on the same footprints (head at the origin, rotation 0).
 */
type Row = [key: string, type: Parameters<typeof moduleDef>[1], w: number, d: number];
type JoinTest = {
  modules: Row[];
  /** [child index, parent index, parent connector, child connector]; module 0 is the head. */
  joins: [number, number, string, string][];
  expected: [x: number, z: number, rotationY: number][];
};
const JOIN_TESTS: Record<string, JoinTest> = {
  A_bagley_straight: {
    modules: [['laf-loveseat', 'ARM_LEFT', 1.388, 0.991], ['armless-chair', 'ARMLESS', 0.674, 1.02], ['raf-loveseat', 'ARM_RIGHT', 1.388, 0.991]],
    joins: [[1, 0, 'r', 'l'], [2, 1, 'r', 'l']],
    expected: [[0, 0, 0], [1.031, 0.0145, 0], [2.062, 0, 0]],
  },
  B_bagley_L_right_corner: {
    modules: [['laf-sofa', 'ARM_LEFT', 1.962, 1.034], ['corner', 'CORNER', 1.084, 1.146], ['raf-loveseat', 'ARM_RIGHT', 1.388, 0.991]],
    joins: [[1, 0, 'r', 'l'], [2, 1, 'f', 'l']],
    expected: [[0, 0, 0], [1.523, 0.056, 0], [1.5695, 1.323, -HALF_PI]],
  },
  C_bagley_L_left_corner_rotated: {
    modules: [['laf-loveseat', 'ARM_LEFT', 1.388, 0.991], ['corner', 'CORNER', 1.084, 1.146], ['raf-sofa', 'ARM_RIGHT', 1.962, 1.034]],
    joins: [[1, 0, 'r', 'l'], [2, 1, 'f', 'l']],
    expected: [[0, 0, 0], [1.236, 0.0775, 0], [1.261, 1.6315, -HALF_PI]],
  },
  D_bagley_L_corner_sofa: {
    modules: [['laf-corner-sofa', 'CORNER_SOFA_LEFT', 2.317, 1.061], ['raf-loveseat', 'ARM_RIGHT', 1.388, 0.991]],
    joins: [[1, 0, 'f', 'l']],
    expected: [[0, 0, 0], [0.663, 1.2245, -HALF_PI]],
  },
  E_bagley_L_wedge: {
    modules: [['laf-loveseat', 'ARM_LEFT', 1.388, 0.991], ['wedge', 'CORNER', 1.05, 1.042], ['raf-loveseat', 'ARM_RIGHT', 1.388, 0.991]],
    joins: [[1, 0, 'r', 'l'], [2, 1, 'f', 'l']],
    expected: [[0, 0, 0], [1.219, 0.0255, 0], [1.2485, 1.2405, -HALF_PI]],
  },
  F_bagley_mixed_finish: {
    modules: [['laf-loveseat', 'ARM_LEFT', 1.388, 0.991], ['armless-sofa', 'ARMLESS', 1.962, 1.027], ['raf-loveseat', 'ARM_RIGHT', 1.388, 0.991]],
    joins: [[1, 0, 'r', 'l'], [2, 1, 'r', 'l']],
    expected: [[0, 0, 0], [1.675, 0.018, 0], [3.35, 0, 0]],
  },
  G_elvas_straight: {
    modules: [['seat', 'ARMLESS', 0.935, 1.0], ['seat-b', 'ARMLESS', 0.93, 1.0], ['chaise', 'CHAISE', 0.93, 1.45], ['narrow-seat', 'ARMLESS', 0.7, 1.0]],
    // The narrow seat joins the head's LEFT: a head with two children.
    joins: [[1, 0, 'r', 'l'], [2, 1, 'r', 'l'], [3, 0, 'l', 'r']],
    expected: [[0, 0, 0], [0.9325, 0, 0], [1.8625, 0.225, 0], [-0.8175, 0, 0]],
  },
};

function joinTest(t: JoinTest): { rev: ModularSystemRevPayload; comp: Composition } {
  const rev = revisionOf(t.modules.map(([key, type, w, d]) => moduleDef(key, type, w, d)));
  const modules: CompositionModule[] = t.modules.map(([key], i) => {
    const join = t.joins.find(([child]) => child === i);
    return {
      itemId: `m${i}`, moduleKey: key,
      ...(join ? { attach: { toItemId: `m${join[1]}`, toConnector: join[2], connector: join[3] } } : {}),
    };
  });
  return { rev, comp: compositionOf(modules, { position: { x: 0, z: 0 } }) };
}

const transformsOf = (comp: Composition, rev: ModularSystemRevPayload) => {
  const layout = layoutComposition(comp, rev);
  if (!layout.ok) throw new Error(layout.reasons.join(','));
  return layout.transforms;
};

describe('MOD-1a layoutComposition: the MOD-0 join tests (joins.py within 1 mm)', () => {
  for (const [name, test] of Object.entries(JOIN_TESTS))
    it(name, () => {
      const { rev, comp } = joinTest(test);
      const transforms = transformsOf(comp, rev);
      test.expected.forEach(([x, z, r], i) => {
        const t = transforms.get(`m${i}`)!;
        expect(Math.abs(t.x - x)).toBeLessThanOrEqual(0.001);
        expect(Math.abs(t.z - z)).toBeLessThanOrEqual(0.001);
        expect(Math.abs(normaliseAngle(t.rotationY - r))).toBeLessThanOrEqual(1e-6);
      });
      // Clean joins: no member overlaps another by more than 1 cm (MOD-0: no visible gap or overlap).
      expect(selfOverlaps(compositionBounds(comp, rev)!)).toEqual([]);
    });

  it('walking both ways from a mid-chain anchor gives the transforms laid out from the head', () => {
    for (const test of Object.values(JOIN_TESTS)) {
      const { rev, comp } = joinTest(test);
      const fromHead = transformsOf({ ...comp, position: { x: 1.2, z: -0.7 }, rotationY: 0.9 }, rev);
      for (const anchor of comp.modules.map((m) => m.itemId)) {
        const t = fromHead.get(anchor)!;
        const fromAnchor = transformsOf({ ...comp, anchorItemId: anchor, position: { x: t.x, z: t.z }, rotationY: t.rotationY }, rev);
        for (const [id, expected] of fromHead) {
          const got = fromAnchor.get(id)!;
          expect(got.x).toBeCloseTo(expected.x, 9);
          expect(got.z).toBeCloseTo(expected.z, 9);
          expect(normaliseAngle(got.rotationY - expected.rotationY)).toBeCloseTo(0, 9);
        }
      }
    }
  });

  it('normalises rotations to (−π, π]', () => {
    expect(normaliseAngle(Math.PI)).toBeCloseTo(Math.PI);
    expect(normaliseAngle(-Math.PI)).toBeCloseTo(Math.PI);
    expect(normaliseAngle(3 * Math.PI / 2)).toBeCloseTo(-HALF_PI);
    const { rev, comp } = joinTest(JOIN_TESTS.B_bagley_L_right_corner!);
    for (const t of transformsOf({ ...comp, rotationY: 7 }, rev).values()) {
      expect(t.rotationY).toBeGreaterThan(-Math.PI);
      expect(t.rotationY).toBeLessThanOrEqual(Math.PI);
    }
  });
});

describe('MOD-1a polarity and chain shape', () => {
  const rev = bagley;
  const reasons = (modules: CompositionModule[], anchor = modules[0]!.itemId) => {
    const layout = layoutComposition(compositionOf(modules, { anchorItemId: anchor }), rev);
    return layout.ok ? [] : layout.reasons;
  };

  it('RIGHT↔RIGHT and LEFT↔LEFT are refused', () => {
    expect(reasons([{ itemId: 'a', moduleKey: 'armless-chair' }, { itemId: 'b', moduleKey: 'armless-chair', attach: { toItemId: 'a', toConnector: 'r', connector: 'r' } }])).toEqual(['polarity']);
    expect(reasons([{ itemId: 'a', moduleKey: 'armless-chair' }, { itemId: 'b', moduleKey: 'armless-chair', attach: { toItemId: 'a', toConnector: 'l', connector: 'l' } }])).toEqual(['polarity']);
    expect(reasons(straightModules(['armless-chair', 'armless-chair']))).toEqual([]);
  });

  it('a FRONT connector joins only its `mates` side, and profiles must match', () => {
    // CORNER FRONT mates LEFT: a RIGHT connector is refused, a LEFT one accepted.
    expect(reasons([{ itemId: 'a', moduleKey: 'corner' }, { itemId: 'b', moduleKey: 'laf-loveseat', attach: { toItemId: 'a', toConnector: 'f', connector: 'r' } }])).toEqual(['polarity']);
    expect(reasons([{ itemId: 'a', moduleKey: 'corner' }, { itemId: 'b', moduleKey: 'raf-loveseat', attach: { toItemId: 'a', toConnector: 'f', connector: 'l' } }])).toEqual([]);
    const front = { key: 'f', x: 0, z: 0, side: 'FRONT', profile: 'p', mates: 'LEFT' } as const;
    expect(connectorsMate(front, front)).toBe(false);
    expect(connectorsMate({ key: 'r', x: 0, z: 0, side: 'RIGHT', profile: 'p' }, { key: 'l', x: 0, z: 0, side: 'LEFT', profile: 'q' })).toBe(false);
  });

  it('unknown module or connector keys are `key`; more than maxModules is `max-modules`', () => {
    expect(reasons([{ itemId: 'a', moduleKey: 'nope' }])).toEqual(['key']);
    expect(reasons([{ itemId: 'a', moduleKey: 'armless-chair' }, { itemId: 'b', moduleKey: 'armless-chair', attach: { toItemId: 'a', toConnector: 'zz', connector: 'l' } }])).toEqual(['key']);
    expect(reasons(straightModules(Array(9).fill('armless-chair')))).toContain('max-modules');
  });

  it('connector reuse, a branch beyond a path, a foreign toItemId and a missing anchor are refused (structural)', () => {
    // Two children on the head's single RIGHT connector.
    const reuse = [
      { itemId: 'a', moduleKey: 'armless-chair' },
      { itemId: 'b', moduleKey: 'armless-chair', attach: { toItemId: 'a', toConnector: 'r', connector: 'l' } },
      { itemId: 'c', moduleKey: 'armless-chair', attach: { toItemId: 'a', toConnector: 'r', connector: 'l' } },
    ];
    expect(reasons(reuse)).toEqual(['chain']);
    // A head with two children (one per side) is a path.
    expect(reasons([
      { itemId: 'a', moduleKey: 'armless-chair' },
      { itemId: 'b', moduleKey: 'armless-chair', attach: { toItemId: 'a', toConnector: 'r', connector: 'l' } },
      { itemId: 'c', moduleKey: 'armless-chair', attach: { toItemId: 'a', toConnector: 'l', connector: 'r' } },
    ])).toEqual([]);
    expect(reasons([{ itemId: 'a', moduleKey: 'armless-chair' }, { itemId: 'b', moduleKey: 'armless-chair', attach: { toItemId: 'x', toConnector: 'r', connector: 'l' } }])).toEqual(['chain']);
    // Two heads, and a cycle without a head.
    expect(reasons([{ itemId: 'a', moduleKey: 'armless-chair' }, { itemId: 'b', moduleKey: 'armless-chair' }])).toEqual(['chain']);
    expect(reasons([
      { itemId: 'a', moduleKey: 'armless-chair', attach: { toItemId: 'b', toConnector: 'r', connector: 'l' } },
      { itemId: 'b', moduleKey: 'armless-chair', attach: { toItemId: 'a', toConnector: 'r', connector: 'l' } },
    ])).toEqual(['chain']);
    expect(reasons(straightModules(['armless-chair']), 'ghost')).toEqual(['anchor']);

    // The shape part is catalogue-free.
    const comp = compositionOf([{ itemId: 'a', moduleKey: 'armless-chair' }, { itemId: 'b', moduleKey: 'armless-chair', attach: { toItemId: 'x', toConnector: 'r', connector: 'l' } }], { anchorItemId: 'ghost' });
    const issues = structuralCompositionIssues(sceneOf([], [comp]));
    expect(issues.find((i) => i.code === 'COMPOSITION_INVALID')).toMatchObject({ severity: 'BLOCK', details: { compositionId: 'c1', reasons: 'anchor,chain' } });
  });
});

describe('MOD-1a finish helpers', () => {
  const comp = compositionOf(straightModules(['laf-loveseat', 'armless-chair', 'raf-loveseat']));

  it('normaliseComposition clears redundant overrides, promotes a shared one and is idempotent', () => {
    const redundant = { ...comp, modules: comp.modules.map((m) => ({ ...m, finishKey: m.itemId === 'm1' ? 'dove' : undefined })) };
    const cleared = normaliseComposition(redundant);
    expect(cleared.modules.every((m) => m.finishKey === undefined)).toBe(true);
    const all = { ...comp, modules: comp.modules.map((m) => ({ ...m, finishKey: 'linen' })) };
    const promoted = normaliseComposition(all);
    expect(promoted.finishKey).toBe('linen');
    expect(promoted.modules.map((m) => m.finishKey)).toEqual([undefined, undefined, undefined]);
    expect(normaliseComposition(promoted)).toBe(promoted);
    const mixed = { ...comp, modules: comp.modules.map((m, i) => (i === 0 ? { ...m, finishKey: 'linen' } : m)) };
    expect(normaliseComposition(mixed)).toBe(mixed);
    expect(normaliseComposition(normaliseComposition(redundant))).toEqual(cleared);
  });

  it('swapFinish clears mapped overrides and keeps the current finish of unmapped modules (`skipped`)', () => {
    // Linen maps the loveseats but not the armless chair.
    const swapped = swapFinish(comp, 'linen', bagleyMapping);
    expect(swapped).toMatchObject({ ok: true, skipped: ['m1'] });
    if (!swapped.ok) return;
    expect(swapped.comp.finishKey).toBe('linen');
    expect(swapped.comp.modules.map((m) => effectiveFinish(swapped.comp, m))).toEqual(['linen', 'dove', 'linen']);
    // Transforms untouched.
    expect(swapped.comp.position).toEqual(comp.position);
    expect(swapFinish(comp, 'nope', bagleyMapping)).toEqual({ ok: false, reason: 'unmapped-finish' });
    // Back to dove: everything mapped, overrides cleared.
    const back = swapFinish(swapped.comp, 'dove', bagleyMapping);
    expect(back.ok && back.comp.modules.every((m) => m.finishKey === undefined)).toBe(true);
  });

  it('setModuleFinish sets or clears one override and refuses unmapped targets', () => {
    const set = setModuleFinish(comp, 'm0', 'linen', bagleyMapping);
    expect(set.ok && set.comp.modules[0]!.finishKey).toBe('linen');
    expect(setModuleFinish(comp, 'm1', 'linen', bagleyMapping)).toEqual({ ok: false, reason: 'unmapped' });
    expect(setModuleFinish(comp, 'ghost', 'linen', bagleyMapping)).toEqual({ ok: false, reason: 'unknown-module' });
    // null is refused when the group finish has no mapping for that module.
    const linenGroup = { ...comp, finishKey: 'linen', modules: comp.modules.map((m) => (m.itemId === 'm1' ? { ...m, finishKey: 'dove' } : m)) };
    expect(setModuleFinish(linenGroup, 'm1', null, bagleyMapping)).toEqual({ ok: false, reason: 'unmapped-group' });
    const cleared = set.ok ? setModuleFinish(set.comp, 'm0', null, bagleyMapping) : null;
    expect(cleared?.ok && cleared.comp.modules[0]!.finishKey).toBe(undefined);
  });
});

describe('MOD-1a configurator helpers', () => {
  it('presetToComposition is deterministic and overrides modules unmapped for the finish with the first mapped one', () => {
    const preset = presetToComposition(bagley, 'straight', 'linen', bagleyMapping, counter());
    expect(preset).toEqual(presetToComposition(bagley, 'straight', 'linen', bagleyMapping, counter()));
    if (!preset.ok) throw new Error(preset.reason);
    expect(preset.comp.id).toBe('id0');
    expect(preset.comp.anchorItemId).toBe('id1');
    expect(preset.comp.modules.map((m) => [m.itemId, m.finishKey, m.attach?.toConnector])).toEqual([
      ['id1', undefined, undefined], ['id2', 'dove', 'r'], ['id3', undefined, 'r'],
    ]);
    const lShape = presetToComposition(bagley, 'l-right', 'dove', bagleyMapping, counter());
    expect(lShape.ok && lShape.comp.modules[2]!.attach).toEqual({ toItemId: 'id2', toConnector: 'f', connector: 'l' });
    expect(presetToComposition(bagley, 'nope', 'dove', bagleyMapping, counter())).toEqual({ ok: false, reason: 'unknown-preset' });
    expect(presetToComposition(bagley, 'straight', 'nope', bagleyMapping, counter())).toEqual({ ok: false, reason: 'unknown-finish' });
    expect(presetToComposition(bagley, 'straight', 'dove', new Map(), counter())).toEqual({ ok: false, reason: 'unmapped-module' });
  });

  it('appendModule joins at a free connector of the named member', () => {
    const comp = compositionOf(straightModules(['laf-loveseat', 'armless-chair']));
    const appended = appendModule(comp, bagley, 'm1', 'raf-loveseat', bagleyMapping, () => 'new');
    expect(appended.ok && appended.comp.modules[2]).toEqual({ itemId: 'new', moduleKey: 'raf-loveseat', attach: { toItemId: 'm1', toConnector: 'r', connector: 'l' } });
    // The arm end has no free connector.
    expect(appendModule(comp, bagley, 'm0', 'armless-chair', bagleyMapping, () => 'x')).toEqual({ ok: false, reason: 'no-join' });
    const full = compositionOf(straightModules(Array(8).fill('armless-chair')));
    expect(appendModule(full, bagley, 'm7', 'armless-chair', bagleyMapping, () => 'x')).toEqual({ ok: false, reason: 'max-modules' });
    // Unmapped for the group finish: the first mapped finish as an override.
    const linen = appendModule({ ...comp, finishKey: 'linen' }, bagley, 'm1', 'raf-sofa', bagleyMapping, () => 'n');
    expect(linen.ok && linen.comp.modules[2]!.finishKey).toBe('dove');
  });

  it('removeModule re-chains and keeps a surviving neighbour in place as the new anchor', () => {
    const comp = compositionOf(straightModules(['laf-loveseat', 'armless-chair', 'armless-chair', 'raf-loveseat']), { anchorItemId: 'm1' });
    const before = transformsOf(comp, bagley);
    const middle = removeModule(comp, bagley, 'm1');
    if (!middle.ok) throw new Error(middle.reason);
    expect(middle.comp.anchorItemId).toBe('m0');
    expect(middle.comp.modules.map((m) => m.itemId)).toEqual(['m0', 'm2', 'm3']);
    const after = transformsOf(middle.comp, bagley);
    expect(after.get('m0')).toEqual(before.get('m0'));
    // The far side closes the gap: the second chair takes the removed one's place.
    expect(after.get('m2')!.x).toBeCloseTo(before.get('m1')!.x, 9);
    // Removing the head makes its child the head.
    const head = removeModule(comp, bagley, 'm0');
    expect(head.ok && head.comp.modules.find((m) => !m.attach)?.itemId).toBe('m1');
    expect(head.ok && transformsOf(head.comp, bagley).get('m1')).toEqual(before.get('m1'));
    expect(removeModule(compositionOf(straightModules(['armless-chair'])), bagley, 'm0')).toEqual({ ok: false, reason: 'last-module' });
    // A corner removed from an L: the sofa's RIGHT meets the leg's LEFT.
    const l = compositionOf([
      { itemId: 'a', moduleKey: 'laf-sofa' },
      { itemId: 'b', moduleKey: 'corner', attach: { toItemId: 'a', toConnector: 'r', connector: 'l' } },
      { itemId: 'c', moduleKey: 'raf-loveseat', attach: { toItemId: 'b', toConnector: 'f', connector: 'l' } },
    ]);
    const straight = removeModule(l, bagley, 'b');
    expect(straight.ok && straight.comp.modules[1]!.attach).toEqual({ toItemId: 'a', toConnector: 'r', connector: 'l' });
    // Review m2: the result is normalised (the remaining overrides are promoted to the group finish).
    const mixed = compositionOf(straightModules(['laf-loveseat', 'armless-loveseat', 'raf-loveseat']).map((m, i) => (i < 2 ? { ...m, finishKey: 'linen' } : m)));
    const promoted = removeModule(mixed, bagley, 'm2');
    expect(promoted.ok && promoted.comp.finishKey).toBe('linen');
    expect(promoted.ok && promoted.comp.modules.map((m) => m.finishKey)).toEqual([undefined, undefined]);
    const anchorGone = removeModule(mixed, bagley, 'm0');
    expect(anchorGone.ok && anchorGone.comp.modules.map((m) => m.finishKey)).toEqual(['linen', undefined]);
  });

  it('diffForReconfigure keeps surviving ids and finishes and mints only added modules', () => {
    const old = compositionOf(straightModules(['laf-loveseat', 'armless-chair', 'raf-loveseat'], 'old'), {
      modules: straightModules(['laf-loveseat', 'armless-chair', 'raf-loveseat'], 'old').map((m, i) => (i === 0 ? { ...m, finishKey: 'linen' } : m)),
      anchorItemId: 'old0',
    });
    const fresh = presetToComposition(revisionOf(bagley.modules, {
      presets: [{ key: 'long', labelTr: 'Uzun', shape: 'STRAIGHT', chain: ['laf-loveseat', 'armless-chair', 'armless-chair', 'raf-loveseat'] }],
    }), 'long', 'dove', bagleyMapping, counter('n'));
    if (!fresh.ok) throw new Error(fresh.reason);
    const diff = diffForReconfigure(old, fresh.comp);
    expect(diff.comp.id).toBe('c1');
    expect(diff.comp.modules.map((m) => m.itemId)).toEqual(['old0', 'old1', 'n3', 'n4']);
    expect(diff.kept).toEqual(['old0', 'old1']);
    expect(diff.added).toEqual(['n3', 'n4']);
    expect(diff.removed).toEqual(['old2']);
    expect(diff.comp.modules[0]!.finishKey).toBe('linen');
    expect(diff.comp.modules[1]!.attach?.toItemId).toBe('old0');
    expect(diff.comp.anchorItemId).toBe('old0');
    expect(layoutComposition(diff.comp, bagley).ok).toBe(true);
  });

  it('chainOrder puts a two-child head between its branches', () => {
    const { comp } = joinTest(JOIN_TESTS.G_elvas_straight!);
    expect(chainOrder(comp).map((m) => m.itemId)).toEqual(['m2', 'm1', 'm0', 'm3']);
  });
});

describe('MOD-1a generator: random valid chains over the Bagley revision', () => {
  it('joined neighbours never overlap; every other overlap is reported as COMPOSITION_SELF_OVERLAP', () => {
    let seed = 42;
    const random = () => ((seed = (seed * 1103515245 + 12345) % 2 ** 31) / 2 ** 31);
    const pick = <T,>(values: readonly T[]) => values[Math.floor(random() * values.length)]!;
    const keys = BAGLEY_MODULES.map(([key]) => key);
    const catalog = catalogOf({ 1: bagley });
    const stats = { chains: 0, twoChildHeads: 0, midAnchors: 0, overlapping: 0 };
    for (let n = 0; n < 400; n++) {
      let id = 0;
      const mint = () => `g${id++}`;
      let comp: Composition = compositionOf([{ itemId: mint(), moduleKey: pick(keys) }], {
        rotationY: random() * 6, position: { x: 3 + random() * 4, z: 3 + random() * 4 },
      });
      const length = 2 + Math.floor(random() * 7);
      // Append at any member: the tail, the head (head-side appends give a two-child head) or wherever a connector is free.
      for (let attempt = 0; comp.modules.length < length && attempt < 60; attempt++) {
        const next = appendModule(comp, bagley, pick(comp.modules).itemId, pick(keys), bagleyMapping, mint);
        if (next.ok) comp = next.comp;
      }
      const head = comp.modules.find((m) => !m.attach)!.itemId;
      if (comp.modules.filter((m) => m.attach?.toItemId === head).length === 2) stats.twoChildHeads++;
      // Re-anchor at a random member, at its current transform.
      const anchor = pick(comp.modules).itemId;
      const t = transformsOf(comp, bagley).get(anchor)!;
      if (anchor !== head) stats.midAnchors++;
      comp = { ...comp, anchorItemId: anchor, position: { x: t.x, z: t.z }, rotationY: t.rotationY };

      const bounds = compositionBounds(comp, bagley);
      expect(bounds).not.toBeNull();
      stats.chains++;
      const joined = new Set(comp.modules.flatMap((m) => (m.attach ? [`${m.itemId}|${m.attach.toItemId}`, `${m.attach.toItemId}|${m.itemId}`] : [])));
      const overlaps = selfOverlaps(bounds!);
      for (const [a, b] of overlaps) expect(joined.has(`${a}|${b}`)).toBe(false);
      if (!comp.modules.some((m) => /corner|wedge/.test(m.moduleKey))) expect(overlaps).toEqual([]);
      const report = compositionReport(sceneOf(membersOf(comp, bagley), [comp]), catalog);
      const codes = report.issues.map((i) => i.code);
      expect(codes).not.toContain('COMPOSITION_LAYOUT_MISMATCH');
      expect(codes).not.toContain('COMPOSITION_INVALID');
      expect(codes.includes('COMPOSITION_SELF_OVERLAP')).toBe(overlaps.length > 0);
      if (overlaps.length) stats.overlapping++;
    }
    expect(stats.chains).toBe(400);
    // The generator really reaches the interesting shapes.
    expect(stats.twoChildHeads).toBeGreaterThan(0);
    expect(stats.midAnchors).toBeGreaterThan(0);
    expect(stats.overlapping).toBeGreaterThan(0);
  });
});

describe('MOD-1a validateModularRevPayload and modularCatalogOf', () => {
  it('accepts the Bagley revision', () => {
    expect(validateModularRevPayload(bagley)).toEqual([]);
  });

  it('reports duplicate keys, off-face connectors, ottoman rules, unresolved and overlapping presets, and the size', () => {
    const chair = moduleDef('chair', 'ARMLESS', 0.7, 1);
    const nudged = { ...chair, key: 'nudged', connectors: chair.connectors.map((c) => ({ ...c, x: c.x * 0.5 })) };
    const rev = revisionOf([chair, chair, nudged, { ...moduleDef('pouf', 'OTTOMAN', 0.6, 0.6), free: undefined }], {
      presets: [
        { key: 'p1', labelTr: 'x', shape: 'STRAIGHT', chain: ['chair', 'ghost'] },
        { key: 'p2', labelTr: 'x', shape: 'STRAIGHT', chain: ['nudged', 'nudged'] },
        { key: 'p3', labelTr: 'x', shape: 'STRAIGHT', chain: ['pouf', 'chair'] },
      ],
    });
    const errors = validateModularRevPayload(rev);
    expect(errors).toEqual(expect.arrayContaining([
      'duplicate-module:chair', 'connector-face:nudged:l', 'connector-face:nudged:r', 'free:pouf',
      'preset-module:p1:ghost', 'preset-overlap:p2', 'preset-layout:p3:no-join',
    ]));
    expect(validateModularRevPayload({ ...bagley, rules: { maxModules: 9, openEnd: 'WARN' } })).toEqual(['schema:rules.maxModules']);
    // Review n2: a FRONT connector sits on the front corner of the side it mates (LEFT → x = +w/2, RIGHT → x = −w/2).
    const corner = moduleDef('corner', 'CORNER', 1, 1);
    const wrongSide = { ...corner, connectors: corner.connectors.map((c) => (c.side === 'FRONT' ? { ...c, x: -c.x } : c)) };
    expect(validateModularRevPayload(revisionOf([wrongSide]))).toEqual(['connector-face:corner:f']);
    expect(validateModularRevPayload(revisionOf([moduleDef('rcs', 'CORNER_SOFA_RIGHT', 2, 1), moduleDef('lcs', 'CORNER_SOFA_LEFT', 2, 1)]))).toEqual([]);
    // Every array and string at its schema bound is above 32 kB.
    const key = (prefix: string, i: number) => `${prefix}${i}-`.padEnd(40, 'x');
    const long = { labelTr: 'x'.repeat(120), labelEn: 'y'.repeat(120) };
    const big = revisionOf(
      Array.from({ length: 16 }, (_, i) => {
        const m = moduleDef(key('m', i), 'ARMLESS', 1, 1, 'p'.repeat(40));
        return { ...m, ...long, connectors: m.connectors.map((c) => ({ ...c, key: key(`c${c.key}`, i) })) };
      }),
      {
        finishes: Array.from({ length: 48 }, (_, i) => ({ key: key('f', i), ...long, colourHex: '#abcdef' })),
        presets: Array.from({ length: 16 }, (_, i) => ({ key: key('p', i), labelTr: 'x'.repeat(120), shape: 'STRAIGHT' as const, chain: Array.from({ length: 8 }, (_, j) => key('m', j)) })),
      },
    );
    expect(new TextEncoder().encode(JSON.stringify(big)).length).toBeGreaterThan(32 * 1024);
    expect(validateModularRevPayload(big)).toContain('size');
  });

  it('drops and reports a revision that does not parse', () => {
    const dropped: unknown[] = [];
    const catalog = modularCatalogOf({
      systems: [{ id: 's', status: 'ACTIVE', vendorId: 'v', currentRev: 2 }],
      revisions: [{ systemId: 's', rev: 1, payload: bagley }, { systemId: 's', rev: 2, payload: { payloadVersion: 2 } }],
      mapping: [{ systemId: 's', moduleKey: 'corner', finishKey: 'dove', productId: 'p', variantId: null }],
    }, (d) => dropped.push(d));
    expect([...catalog.get('s')!.revisions.keys()]).toEqual([1]);
    expect(dropped).toMatchObject([{ systemId: 's', rev: 2 }]);
    expect(catalog.get('s')!.mapping.get(modularMappingKey('corner', 'dove'))).toEqual({ productId: 'p', variantId: null });
  });

  it('compositionBounds gives the group rectangle in world x/z', () => {
    const { rev, comp } = joinTest(JOIN_TESTS.A_bagley_straight!);
    const bounds = compositionBounds(comp, rev)!;
    expect(bounds.rect.minX).toBeCloseTo(-0.694, 6);
    expect(bounds.rect.maxX).toBeCloseTo(2.062 + 0.694, 6);
    expect(bounds.rect.minZ).toBeCloseTo(-0.4955, 6);
    expect(bounds.members.size).toBe(3);
    expect(compositionBounds({ ...comp, anchorItemId: 'ghost' }, rev)).toBeNull();
  });
});

describe('MOD-2 defaultConnectors (MOD-00 §3.2 table)', () => {
  it('is the exported copy the test kit uses, with stable l/r/f keys and FRONT mates', () => {
    const types = new Set<string>();
    for (const t of Object.values(JOIN_TESTS)) {
      for (const [key, type, w, d] of t.modules) {
        types.add(type);
        const connectors = defaultConnectors(type, { w, d });
        expect(moduleDef(key, type, w, d).connectors).toEqual(connectors);
        for (const c of connectors) {
          expect(['l', 'r', 'f']).toContain(c.key);
          if (c.side === 'FRONT') expect(c.mates).toBeDefined();
          else expect(c.mates).toBeUndefined();
        }
      }
    }
    expect([...types].sort()).toEqual(['ARMLESS', 'ARM_LEFT', 'ARM_RIGHT', 'CHAISE', 'CORNER', 'CORNER_SOFA_LEFT'].sort());
  });

  it('puts connectors on the back edge, FRONT on the front, and carries the profile', () => {
    expect(defaultConnectors('ARMLESS', { w: 2, d: 1 }, 'bagley')).toEqual([
      { key: 'l', x: -1, z: -0.5, side: 'LEFT', profile: 'bagley' },
      { key: 'r', x: 1, z: -0.5, side: 'RIGHT', profile: 'bagley' },
    ]);
    expect(defaultConnectors('CORNER', { w: 1, d: 1 })[1]).toEqual({ key: 'f', x: 0.5, z: 0.5, side: 'FRONT', profile: 'seat', mates: 'LEFT' });
    expect(defaultConnectors('CORNER_SOFA_RIGHT', { w: 2, d: 1 })).toEqual([{ key: 'f', x: -1, z: 0.5, side: 'FRONT', profile: 'seat', mates: 'RIGHT' }]);
    expect(defaultConnectors('OTTOMAN', { w: 1, d: 1 })).toEqual([]);
  });
});

describe('MOD-9a storage module types', () => {
  const SYSTEM_ID_FOR_STORAGE = '1c2d3e4f-5a6b-4c7d-8e9f-0a1b2c3d4e5f';
  // Iris Ohyama CX series (MOD-9 §0.1): 29 cm deep cubes and a 29 × 29 corner piece; metres.
  const cx1 = moduleDef('cx1', 'UNIT', 0.415, 0.29);
  const cx3 = moduleDef('cx3', 'UNIT', 0.414, 0.29);
  const cx3c = moduleDef('cx3c', 'CORNER_UNIT', 0.29, 0.29);
  const storage = revisionOf([cx1, cx3, cx3c], {
    finishes: [{ key: 'brown', labelTr: 'Kahve', labelEn: 'Brown' }],
    presets: [
      { key: 'run', labelTr: 'Düz', shape: 'STRAIGHT', chain: ['cx1', 'cx3', 'cx1'] },
      { key: 'l', labelTr: 'L', shape: 'L_RIGHT', chain: ['cx3', 'cx3c', 'cx1'] },
    ],
    rules: { maxModules: 8, openEnd: 'ALLOW' },
  });

  it('UNIT joins like ARMLESS and CORNER_UNIT like CORNER, on the storage profile', () => {
    expect(defaultConnectors('UNIT', { w: 0.4, d: 0.3 })).toEqual([
      { key: 'l', x: -0.2, z: -0.15, side: 'LEFT', profile: 'storage' },
      { key: 'r', x: 0.2, z: -0.15, side: 'RIGHT', profile: 'storage' },
    ]);
    expect(defaultConnectors('CORNER_UNIT', { w: 0.3, d: 0.3 })).toEqual([
      { key: 'l', x: -0.15, z: -0.15, side: 'LEFT', profile: 'storage' },
      { key: 'f', x: 0.15, z: 0.15, side: 'FRONT', profile: 'storage', mates: 'LEFT' },
    ]);
    // The geometry is the sofa twin's; only the default profile differs.
    const strip = (cs: readonly { profile: string }[]) => cs.map(({ profile: _p, ...c }) => c);
    expect(strip(defaultConnectors('UNIT', { w: 1, d: 1 }))).toEqual(strip(defaultConnectors('ARMLESS', { w: 1, d: 1 })));
    expect(strip(defaultConnectors('CORNER_UNIT', { w: 1, d: 1 }))).toEqual(strip(defaultConnectors('CORNER', { w: 1, d: 1 })));
    expect(defaultConnectors('UNIT', { w: 1, d: 1 }, 'iris')[0]!.profile).toBe('iris');
    // Sofa defaults are unchanged.
    expect(defaultConnectors('ARMLESS', { w: 1, d: 1 })[0]!.profile).toBe('seat');
  });

  it('lays out a straight run and an L with CORNER_UNIT (the arm turns 90°, no self-overlap)', () => {
    expect(validateModularRevPayload(storage, 'STORAGE')).toEqual([]);
    const mapping = new Map(storage.modules.map((m) => [modularMappingKey(m.key, 'brown'), { productId: `p-${m.key}`, variantId: null }] as const));
    const l = presetToComposition(storage, 'l', 'brown', mapping, counter());
    if (!l.ok) throw new Error(l.reason);
    expect(l.comp.modules[2]!.attach).toEqual({ toItemId: 'id2', toConnector: 'f', connector: 'l' });
    const comp = { ...l.comp, systemId: SYSTEM_ID_FOR_STORAGE, systemRev: 1 } as Composition;
    const layout = layoutComposition(comp, storage);
    if (!layout.ok) throw new Error(layout.reasons.join(','));
    const head = layout.transforms.get('id1')!;
    const arm = layout.transforms.get('id3')!;
    expect(Math.abs(normaliseAngle(arm.rotationY - head.rotationY))).toBeCloseTo(Math.PI / 2, 6);
    expect(selfOverlaps(compositionBounds(comp, storage)!)).toEqual([]);
    const run = presetToComposition(storage, 'run', 'brown', mapping, counter());
    if (!run.ok) throw new Error(run.reason);
    const runLayout = layoutComposition({ ...run.comp, systemId: SYSTEM_ID_FOR_STORAGE, systemRev: 1 } as Composition, storage);
    expect(runLayout.ok).toBe(true);
  });

  it('refuses module types outside the kind (type-kind) and free modules outside SOFA (free-kind)', () => {
    expect(validateModularRevPayload(bagley, 'SOFA')).toEqual([]);
    expect(validateModularRevPayload(bagley)).toEqual([]);
    // A sofa type in a STORAGE revision and a storage type in a SOFA revision.
    const sofaInStorage = revisionOf([cx1, moduleDef('chair', 'ARMLESS', 0.415, 0.29, 'storage')]);
    expect(validateModularRevPayload(sofaInStorage, 'STORAGE')).toEqual(['type-kind:chair']);
    expect(validateModularRevPayload(sofaInStorage, 'SOFA')).toEqual(['type-kind:cx1']);
    // An ottoman (free) in a STORAGE revision: both its type and its `free` are refused.
    const pouf = moduleDef('pouf', 'OTTOMAN', 0.5, 0.5);
    expect(validateModularRevPayload(revisionOf([cx1, pouf]), 'STORAGE')).toEqual(['type-kind:pouf', 'free-kind:pouf']);
    // WARDROBE is reserved: no type is allowed.
    expect(validateModularRevPayload(storage, 'WARDROBE')).toEqual(['type-kind:cx1', 'type-kind:cx3', 'type-kind:cx3c']);
    // Without a kind the kind rules are not checked (today's callers).
    expect(validateModularRevPayload(sofaInStorage)).toEqual([]);
  });

  it('carries the kind on the catalogue entry (absent = SOFA)', () => {
    const catalog = modularCatalogOf({
      systems: [
        { id: 'sofa', status: 'ACTIVE', vendorId: 'v', currentRev: 1 },
        { id: 'shelf', status: 'ACTIVE', kind: 'STORAGE', vendorId: 'v', currentRev: 1 },
        { id: 'named-sofa', status: 'HIDDEN', kind: 'SOFA', vendorId: 'v', currentRev: 1 },
      ],
      revisions: [
        { systemId: 'sofa', rev: 1, payload: bagley },
        { systemId: 'shelf', rev: 1, payload: storage },
      ],
      mapping: [],
    });
    expect(catalog.get('sofa')!.kind).toBe('SOFA');
    expect(catalog.get('shelf')!.kind).toBe('STORAGE');
    expect(catalog.get('named-sofa')!.kind).toBe('SOFA');
    expect(catalog.get('shelf')!.revisions.get(1)).toEqual(storage);
  });

  it('an older bundle drops a revision with a module type it does not know (MOD-9 §8.1)', () => {
    const dropped: { reason: string }[] = [];
    const unknownType = { ...storage, modules: storage.modules.map((m) => (m.key === 'cx1' ? { ...m, moduleType: 'STACK_UNIT' } : m)) };
    const catalog = modularCatalogOf(
      {
        systems: [{ id: 'shelf', status: 'ACTIVE', kind: 'STORAGE', vendorId: 'v', currentRev: 2 }],
        revisions: [{ systemId: 'shelf', rev: 1, payload: storage }, { systemId: 'shelf', rev: 2, payload: unknownType }],
        mapping: [],
      },
      (d) => dropped.push(d),
    );
    expect([...catalog.get('shelf')!.revisions.keys()]).toEqual([1]);
    expect(dropped).toHaveLength(1);
  });
});
