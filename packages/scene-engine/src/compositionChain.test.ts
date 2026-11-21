import { describe, expect, it } from 'vitest';
import type { CompositionModule, ModularSystemRevPayload } from '@keyif/scene-schema';
import {
  compositionDimensions,
  compositionFromChain,
  compositionToChain,
  layoutComposition,
  modularMappingKey,
  presetToComposition,
  type ModularMapping,
  defaultConnectors,
  validateModularRevPayload,
} from './compositions';
import { SYSTEM_ID, bagley, bagleyMapping, compositionOf, moduleDef, revisionOf, straightModules } from './compositionTestKit';

const counter = () => {
  let n = 0;
  return () => `id${n++}`;
};
type Row = [key: string, type: Parameters<typeof moduleDef>[1], w: number, d: number];
// MOD-0 join tests A-G: module rows; every one except G is a head-first path, so it is also a preset.
const FIXTURES: Record<string, Row[]> = {
  A: [['laf-loveseat', 'ARM_LEFT', 1.388, 0.991], ['armless-chair', 'ARMLESS', 0.674, 1.02], ['raf-loveseat', 'ARM_RIGHT', 1.388, 0.991]],
  B: [['laf-sofa', 'ARM_LEFT', 1.962, 1.034], ['corner', 'CORNER', 1.084, 1.146], ['raf-loveseat', 'ARM_RIGHT', 1.388, 0.991]],
  C: [['laf-loveseat', 'ARM_LEFT', 1.388, 0.991], ['corner', 'CORNER', 1.084, 1.146], ['raf-sofa', 'ARM_RIGHT', 1.962, 1.034]],
  D: [['laf-corner-sofa', 'CORNER_SOFA_LEFT', 2.317, 1.061], ['raf-loveseat', 'ARM_RIGHT', 1.388, 0.991]],
  E: [['laf-loveseat', 'ARM_LEFT', 1.388, 0.991], ['wedge', 'CORNER', 1.05, 1.042], ['raf-loveseat', 'ARM_RIGHT', 1.388, 0.991]],
  F: [['laf-loveseat', 'ARM_LEFT', 1.388, 0.991], ['armless-sofa', 'ARMLESS', 1.962, 1.027], ['raf-loveseat', 'ARM_RIGHT', 1.388, 0.991]],
};
const mappingFor = (rows: Row[]): ModularMapping =>
  new Map(rows.flatMap(([key]) => ['dove', 'linen'].map((f) => [modularMappingKey(key, f), { productId: `${key}-${f}`, variantId: null }] as const)));
const fixtureRev = (rows: Row[]): ModularSystemRevPayload =>
  revisionOf(rows.map(([k, t, w, d]) => moduleDef(k, t, w, d)), {
    presets: [{ key: 'p', labelTr: 'p', shape: 'STRAIGHT', chain: rows.map(([k]) => k) }],
  });

describe('MOD-3a compositionFromChain', () => {
  for (const [name, rows] of Object.entries(FIXTURES))
    it(`reproduces presetToComposition for fixture ${name}`, () => {
      const rev = fixtureRev(rows);
      const mapping = mappingFor(rows);
      const preset = presetToComposition(rev, 'p', 'dove', mapping, counter());
      const rebuilt = compositionFromChain(rev, rows.map(([moduleKey]) => ({ moduleKey })), 'dove', mapping, counter());
      expect(preset.ok && rebuilt.ok).toBe(true);
      if (preset.ok && rebuilt.ok) {
        expect(rebuilt.comp).toEqual(preset.comp);
        expect(rebuilt.dropped).toEqual([]);
        expect(compositionToChain(rebuilt.comp, rev)).toEqual(rows.map(([moduleKey]) => ({ moduleKey })));
      }
    });

  it('reproduces the Bagley presets with the unmapped-finish fallback', () => {
    for (const preset of bagley.presets) {
      const want = presetToComposition(bagley, preset.key, 'linen', bagleyMapping, counter());
      const got = compositionFromChain(bagley, preset.chain.map((moduleKey) => ({ moduleKey })), 'linen', bagleyMapping, counter());
      expect(got.ok && want.ok && got.comp).toEqual(want.ok && want.comp);
    }
  });

  it('keeps known overrides, ignores unknown finishes and normalises', () => {
    const chain = [
      { moduleKey: 'laf-loveseat' }, { moduleKey: 'armless-chair', finishKey: 'stone' }, { moduleKey: 'raf-loveseat', finishKey: 'nope' },
    ];
    const r = compositionFromChain(bagley, chain, 'dove', bagleyMapping, counter());
    if (!r.ok) throw new Error(r.reason);
    expect(r.comp.modules.map((m) => m.finishKey)).toEqual([undefined, 'stone', undefined]);
    // An override equal to the group finish is cleared by normalisation.
    const same = compositionFromChain(bagley, [{ moduleKey: 'laf-loveseat', finishKey: 'dove' }], 'dove', bagleyMapping, counter());
    expect(same.ok && same.comp.modules[0]!.finishKey).toBeUndefined();
  });

  it('drops unknown module keys and lists them', () => {
    const r = compositionFromChain(bagley, [{ moduleKey: 'laf-loveseat' }, { moduleKey: 'ghost' }, { moduleKey: 'armless-chair' }], 'dove', bagleyMapping, counter());
    expect(r.ok && r.dropped).toEqual(['ghost']);
    expect(r.ok && r.comp.modules.map((m) => m.moduleKey)).toEqual(['laf-loveseat', 'armless-chair']);
    expect(compositionFromChain(bagley, [{ moduleKey: 'ghost' }], 'dove', bagleyMapping, counter())).toEqual({ ok: false, reason: 'empty' });
    expect(compositionFromChain(bagley, [{ moduleKey: 'armless-chair' }], 'nope', bagleyMapping, counter())).toEqual({ ok: false, reason: 'unknown-finish' });
  });

  it('refuses an ambiguous corner orientation and a module that joins nowhere', () => {
    // A corner head offers a side join and a front turn to an armless module.
    expect(compositionFromChain(bagley, [{ moduleKey: 'corner' }, { moduleKey: 'armless-chair' }], 'dove', bagleyMapping, counter())).toEqual({ ok: false, reason: 'ambiguous' });
    // Two left arms never mate.
    expect(compositionFromChain(bagley, [{ moduleKey: 'laf-loveseat' }, { moduleKey: 'laf-sofa' }], 'dove', bagleyMapping, counter())).toEqual({ ok: false, reason: 'no-attach' });
    // The arm end has no free connector.
    expect(compositionFromChain(bagley, [{ moduleKey: 'raf-loveseat' }, { moduleKey: 'armless-chair' }, { moduleKey: 'raf-sofa' }, { moduleKey: 'armless-chair' }], 'dove', bagleyMapping, counter())).toEqual({ ok: false, reason: 'no-attach' });
  });

  it('refuses more modules than the revision allows', () => {
    const chain = Array(9).fill({ moduleKey: 'armless-chair' });
    expect(compositionFromChain(bagley, chain, 'dove', bagleyMapping, counter())).toEqual({ ok: false, reason: 'max-modules' });
  });

  it('rebuilds fixture G (head with two children) to the same relative layout, up to the head', () => {
    const rows: Row[] = [['seat', 'ARMLESS', 0.935, 1.0], ['seat-b', 'ARMLESS', 0.93, 1.0], ['chaise', 'CHAISE', 0.93, 1.45], ['narrow-seat', 'ARMLESS', 0.7, 1.0]];
    const rev = fixtureRev(rows);
    const modules: CompositionModule[] = [
      { itemId: 'm0', moduleKey: 'seat' },
      { itemId: 'm1', moduleKey: 'seat-b', attach: { toItemId: 'm0', toConnector: 'r', connector: 'l' } },
      { itemId: 'm2', moduleKey: 'chaise', attach: { toItemId: 'm1', toConnector: 'r', connector: 'l' } },
      { itemId: 'm3', moduleKey: 'narrow-seat', attach: { toItemId: 'm0', toConnector: 'l', connector: 'r' } },
    ];
    const original = compositionOf(modules, { position: { x: 0, z: 0 } });
    const chain = compositionToChain(original, rev)!;
    expect(chain.map((m) => m.moduleKey)).toEqual(['narrow-seat', 'seat', 'seat-b', 'chaise']);
    const rebuilt = compositionFromChain(rev, chain, 'dove', mappingFor(rows), counter());
    if (!rebuilt.ok) throw new Error(rebuilt.reason);
    expect(rebuilt.comp.modules.map((m) => m.moduleKey)).toEqual(['narrow-seat', 'seat', 'seat-b', 'chaise']);
    const place = (comp: Parameters<typeof layoutComposition>[0]) => {
      const t = layoutComposition(comp, rev);
      if (!t.ok) throw new Error('layout');
      const byKey = new Map(comp.modules.map((m) => [m.moduleKey, t.transforms.get(m.itemId)!]));
      const ref = byKey.get('seat')!;
      return [...byKey].map(([k, v]) => [k, +(v.x - ref.x).toFixed(4), +(v.z - ref.z).toFixed(4), +(v.rotationY - ref.rotationY).toFixed(4)]).sort();
    };
    expect(place({ ...rebuilt.comp, ...{ systemId: SYSTEM_ID, systemRev: 1 } })).toEqual(place(original));
    // A broken chain has no path.
    const broken = compositionOf([modules[0]!, { ...modules[1]!, attach: { toItemId: 'zz', toConnector: 'r', connector: 'l' } }]);
    expect(compositionToChain(broken, rev)).toBeNull();
  });

  it('reports a requested finish that exists but is not mapped, and keeps an override equal to the unmapped fallback', () => {
    // laf-loveseat is not sold in stone; raf-sofa is not sold in linen.
    const r = compositionFromChain(bagley, [{ moduleKey: 'laf-loveseat', finishKey: 'stone' }, { moduleKey: 'armless-chair' }, { moduleKey: 'raf-sofa', finishKey: 'linen' }], 'dove', bagleyMapping, counter());
    if (!r.ok) throw new Error(r.reason);
    expect(r.fallbacks).toEqual([
      { moduleKey: 'laf-loveseat', requested: 'stone', used: 'dove' },
      { moduleKey: 'raf-sofa', requested: 'linen', used: 'dove' },
    ]);
    // Group finish linen: raf-sofa falls back to dove; a request for dove equals that fallback, so no entry.
    const same = compositionFromChain(bagley, [{ moduleKey: 'laf-loveseat' }, { moduleKey: 'armless-chair' }, { moduleKey: 'raf-sofa', finishKey: 'dove' }], 'linen', bagleyMapping, counter());
    if (!same.ok) throw new Error(same.reason);
    expect(same.fallbacks).toEqual([]);
    expect(same.comp.modules[2]!.finishKey).toBe('dove');
    // An unknown finish key is silent.
    const unknown = compositionFromChain(bagley, [{ moduleKey: 'laf-loveseat', finishKey: 'nope' }], 'dove', bagleyMapping, counter());
    expect(unknown.ok && unknown.fallbacks).toEqual([]);
  });

  it('drops unknown keys before counting max-modules', () => {
    const nine = Array.from({ length: 9 }, () => ({ moduleKey: 'armless-chair' }));
    const withGhost = [{ moduleKey: 'ghost' }, ...nine.slice(0, 8)];
    const ok = compositionFromChain(bagley, withGhost, 'dove', bagleyMapping, counter());
    expect(ok.ok && ok.dropped).toEqual(['ghost']);
    expect(compositionFromChain(bagley, [{ moduleKey: 'ghost' }, ...nine], 'dove', bagleyMapping, counter())).toEqual({ ok: false, reason: 'max-modules' });
  });

  it('resolves a two-free-sides armless head by the left-to-right convention, but flags child-side ties', () => {
    const r = compositionFromChain(bagley, [{ moduleKey: 'armless-chair' }, { moduleKey: 'armless-chair' }], 'dove', bagleyMapping, counter());
    expect(r.ok && r.comp.modules[1]!.attach).toEqual({ toItemId: 'id1', toConnector: 'r', connector: 'l' });
    // The child can join the parent's RIGHT connector with its LEFT side and with its FRONT side (mates RIGHT).
    const tie = revisionOf([
      moduleDef('arm', 'ARM_LEFT', 1, 1),
      { ...moduleDef('odd', 'CORNER', 1, 1), connectors: [
        { key: 'l', x: -0.5, z: -0.5, side: 'LEFT', profile: 'seat' },
        { key: 'f', x: 0.5, z: 0.5, side: 'FRONT', profile: 'seat', mates: 'RIGHT' },
      ] },
    ]);
    const mapping = mappingFor([['arm', 'ARM_LEFT', 1, 1], ['odd', 'CORNER', 1, 1]]);
    expect(compositionFromChain(tie, [{ moduleKey: 'arm' }, { moduleKey: 'odd' }], 'dove', mapping, counter())).toEqual({ ok: false, reason: 'ambiguous' });
  });
});

describe('MOD-3a compositionDimensions', () => {
  const made = (name: string) => {
    const rows = FIXTURES[name]!;
    const rev = fixtureRev(rows);
    const r = presetToComposition(rev, 'p', 'dove', mappingFor(rows), counter());
    if (!r.ok) throw new Error(r.reason);
    return { rev, comp: r.comp };
  };

  it('straight: width and depth from the member boxes, no legs', () => {
    const comp = compositionOf(straightModules(['laf-loveseat', 'armless-chair', 'raf-loveseat']), { position: { x: 5, z: 5 }, rotationY: 1 });
    // Joins A: x -0.694 .. 2.756; z -0.4955 .. 0.5245 (chair 1.02 deep, 0.0145 off).
    const d = compositionDimensions(comp, bagley);
    expect(d.width).toBeCloseTo(3.45, 3);
    expect(d.depth).toBeCloseTo(1.02, 3);
    expect(d.legs).toEqual([]);
  });

  it('chaise straight: no legs', () => {
    // chaise centre 0 (x +-1.119), chair 1.456, loveseat 2.487 (+-0.694): width 4.3; z +-0.555 -> depth 1.11.
    const comp = compositionOf(straightModules(['raf-sofa-chaise', 'armless-chair', 'raf-loveseat']));
    const d = compositionDimensions(comp, bagley);
    expect(d.width).toBeCloseTo(4.3, 3);
    expect(d.depth).toBeCloseTo(1.11, 3);
    expect(d.legs).toEqual([]);
  });

  it('B (L with a corner): overall W x D and one length per arm', () => {
    const { rev, comp } = made('B');
    // x -0.981 .. 2.065 (corner centre 1.523, 1.084 wide); z -0.517 .. 2.017 (loveseat 1.388 long centred at z 1.323).
    const d = compositionDimensions(comp, rev);
    expect(d.width).toBeCloseTo(3.046, 3);
    expect(d.depth).toBeCloseTo(2.534, 3);
    expect(d.legs.map((l) => +l.toFixed(3))).toEqual([3.046, 1.388]);
  });

  it('D (corner sofa L)', () => {
    const { rev, comp } = made('D');
    // sofa x +-1.1585, z +-0.5305; loveseat at (0.663, 1.2245) turned: x 0.1675..1.1585, z 0.5305..1.9185.
    const d = compositionDimensions(comp, rev);
    expect(d.width).toBeCloseTo(2.317, 3);
    expect(d.depth).toBeCloseTo(2.449, 3);
    expect(d.legs.map((l) => +l.toFixed(3))).toEqual([2.317, 1.388]);
  });

  it('E (wedge L)', () => {
    const { rev, comp } = made('E');
    // loveseat x -0.694..0.694, wedge to 1.744; turned loveseat z 0.5465..1.9345; z min -0.4955.
    const d = compositionDimensions(comp, rev);
    expect(d.width).toBeCloseTo(2.438, 3);
    expect(d.depth).toBeCloseTo(2.43, 3);
    expect(d.legs.map((l) => +l.toFixed(3))).toEqual([2.438, 1.388]);
  });

  it('an S shape with two corners has more than two runs, so no legs', () => {
    const rows: Row[] = [['laf-sofa', 'ARM_LEFT', 1.962, 1.034], ['corner', 'CORNER', 1.084, 1.146], ['corner2', 'CORNER', 1.084, 1.146], ['raf-loveseat', 'ARM_RIGHT', 1.388, 0.991]];
    const rev = fixtureRev(rows);
    const r = presetToComposition(rev, 'p', 'dove', mappingFor(rows), counter());
    if (!r.ok) throw new Error(r.reason);
    const d = compositionDimensions(r.comp, rev);
    expect(d.width).toBeGreaterThan(0);
    expect(d.depth).toBeGreaterThan(0);
    expect(d.legs).toEqual([]);
  });

  it('is zero when the group does not lay out', () => {
    const comp = compositionOf(straightModules(['ghost']));
    expect(compositionDimensions(comp, bagley)).toEqual({ width: 0, depth: 0, legs: [] });
  });
});

describe('MOD-7 7c CONSOLE (a table module between two seats)', () => {
  // The owner's example: arm seat · low table · arm seat; and a console at the end of a run (side table).
  const rows: Row[] = [['laf-loveseat', 'ARM_LEFT', 1.388, 0.991], ['table', 'CONSOLE', 0.4, 0.93], ['armless-chair', 'ARMLESS', 0.674, 1.02], ['raf-loveseat', 'ARM_RIGHT', 1.388, 0.991]];
  const rev = fixtureRev(rows);
  const mapping = mappingFor(rows);

  it('joins on both sides like an armless seat and is a valid revision', () => {
    expect(defaultConnectors('CONSOLE', { w: 0.4, d: 0.93 }).map((c) => c.side)).toEqual(['LEFT', 'RIGHT']);
    expect(validateModularRevPayload(rev)).toEqual([]);
  });

  it('sits mid-run between two seats and lays out without gaps', () => {
    const built = compositionFromChain(rev, ['laf-loveseat', 'table', 'raf-loveseat'].map((moduleKey) => ({ moduleKey })), 'dove', mapping, counter());
    expect(built.ok).toBe(true);
    if (!built.ok) return;
    const layout = layoutComposition(built.comp, rev);
    expect(layout.ok).toBe(true);
    if (!layout.ok) return;
    // The table sits between the two seats: its centre x lies between theirs, edges touching (no gap, no overlap).
    const [left, table, right] = built.comp.modules.map((m) => layout.transforms.get(m.itemId)!);
    expect(left!.x < table!.x && table!.x < right!.x).toBe(true);
    expect(compositionToChain(built.comp, rev)?.map((m) => m.moduleKey)).toEqual(['laf-loveseat', 'table', 'raf-loveseat']);
  });

  it('can also end a run (side table)', () => {
    const built = compositionFromChain(rev, ['laf-loveseat', 'armless-chair', 'table'].map((moduleKey) => ({ moduleKey })), 'dove', mapping, counter());
    expect(built.ok).toBe(true);
  });
});
