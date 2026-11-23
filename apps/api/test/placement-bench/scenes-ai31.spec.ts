import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { layoutUnreachableOpenings, validateScene, wallsOf } from '@keyif/scene-engine';
import { benchDiff } from './diff';
import { parseRatings, readRatings, reasonsWithoutRule } from './ratings';
import { renderSheet } from './render';
import { runScene } from './run';
import { formatDiff, main, splitHeldout } from './runner';
import { loadHeldoutScenes, loadScenes, REPO, worldFor, type BenchScene } from './scenes';

afterEach(() => { vi.unstubAllEnvs(); vi.restoreAllMocks(); });
const NEW = ['s31-1', 's31-2', 's31-3', 's31-4', 's31-5', 's31-6', 's31-7'], HELD = ['h31-1', 'h31-2', 'h31-3', 'h31-4', 'h31-5'];
const ORIGINAL = ['a-owner', 'a-narrow', 'a-wide', 'a-bedroom', 'a-small-bedroom', 'a-dining-office', 'a-partly-furnished', 'a-irregular', 'a-balcony', 'a-inward-door', 'a-outward-door', 'a-cannot-fit',
  'b-owner', 'b-narrow', 'b-wide', 'b-bedroom', 'b-small-bedroom', 'b-dining-office', 'b-partly-furnished', 'b-irregular', 'b-balcony', 'b-inward-door', 'b-outward-door', 'b-cannot-fit'];

async function validate(scene: BenchScene) {
  const { working, world } = worldFor(scene), products = (await world.catalog.catalogForProductIds(world.products.map((p) => p.id))).dims;
  return { issues: validateScene(scene.room, working, products).issues, unreachable: layoutUnreachableOpenings({ room: scene.room, products }, working) };
}

describe('AI-31 T5 scenes', () => {
  it('appends the seven scenes after the 24 existing ones, in order, without touching them', () => {
    expect(loadScenes({ heldout: false }).map((s) => s.id)).toEqual([...ORIGINAL, ...NEW]);
  });
  it.each(NEW)('%s has a context and no initial validator BLOCK', async (id) => {
    const scene = loadScenes().find((s) => s.id === id)!;
    expect(scene.context, id).toBeDefined();
    const { issues, unreachable } = await validate(scene);
    expect(issues.filter((i) => i.severity === 'BLOCK'), id).toEqual([]);
    expect(unreachable, id).toEqual([]);
  });
  it('every context lists exactly the room openings, and kitchen doors are serving sources 0.3 m inside along the inward normal', () => {
    for (const scene of [...loadScenes(), ...loadHeldoutScenes()].filter((s) => /^[sh]31-/.test(s.id))) {
      const ctx = scene.context!, roomIds = scene.room.openings.map((o) => o.id).sort();
      expect(ctx.openings.map((o) => o.id), scene.id).toEqual(roomIds);
      const walls = wallsOf(scene.room.floorPolygon), kitchens = ctx.openings.filter((o) => o.roomType === 'KITCHEN');
      expect(ctx.servingSources.map((s) => s.openingId).sort(), scene.id).toEqual(kitchens.map((o) => o.id).sort());
      for (const source of ctx.servingSources) {
        expect(source.kind).toBe('kitchenDoor');
        const o = scene.room.openings.find((x) => x.id === source.openingId)!, w = walls[o.wallIndex]!, along = o.offset + o.width / 2;
        expect(source.point[0]).toBeCloseTo(w.start[0] + w.dir[0] * along + w.inwardNormal[0] * 0.3, 5);
        expect(source.point[1]).toBeCloseTo(w.start[1] + w.dir[1] * along + w.inwardNormal[1] * 0.3, 5);
      }
    }
  });
  it('encodes the intended topology of each scene', () => {
    const s = (id: string) => loadScenes().find((x) => x.id === id)!, walls = (sc: BenchScene) => wallsOf(sc.room.floorPolygon);
    const kitchenWall = (sc: BenchScene) => walls(sc)[sc.room.openings.find((o) => o.id === 'kitchen-door')!.wallIndex]!.length;
    expect(kitchenWall(s('s31-1'))).toBeCloseTo(3.6); // short wall, centred
    const k1 = s('s31-1').room.openings.find((o) => o.id === 'kitchen-door')!;
    expect(k1.offset + k1.width / 2).toBeCloseTo(1.8);
    expect(kitchenWall(s('s31-2'))).toBeCloseTo(4.2); // long wall, near a corner
    expect(s('s31-3').context!.servingSources).toEqual([]);
    expect(s('s31-3').fixed.every((i) => i.productKey === 'mutfak-dolabi-60')).toBe(true);
    expect(s('s31-4').context!.servingSources).toEqual([]);
    expect(s('s31-4').context!.openings.find((o) => o.id === 'hall-door')).toMatchObject({ leadsTo: 'room', roomType: 'HALLWAY' });
    const win = (id: string) => s(id).room.openings.find((o) => o.type === 'WINDOW')!.wallIndex;
    expect(win('s31-5')).toBe(2); // opposite the TV wall (wall 0)
    expect(win('s31-6')).toBe(3);
  });
  it('s31-7 has a TV wider than its unit', async () => {
    const scene = loadScenes().find((s) => s.id === 's31-7')!;
    const { world } = worldFor(scene), dims = (await world.catalog.catalogForProductIds(scene.items.map((i) => i.productKey))).dims;
    expect(dims.get('tv-65')!.width).toBeGreaterThan(dims.get('golden-tvstand')!.width);
  });
});

describe('AI-31 T5 held-out set', () => {
  it('is excluded by default and included with the flag or BENCH_HELDOUT=1, always marked', () => {
    vi.stubEnv('BENCH_HELDOUT', '');
    expect(loadScenes().map((s) => s.id)).not.toContain('h31-1');
    expect(loadScenes({ heldout: true }).map((s) => s.id)).toEqual([...ORIGINAL, ...NEW, ...HELD]);
    vi.stubEnv('BENCH_HELDOUT', '1');
    expect(loadScenes().map((s) => s.id)).toEqual([...ORIGINAL, ...NEW, ...HELD]);
    expect(loadScenes({ heldout: false }).map((s) => s.id)).not.toContain('h31-1');
    const marked = loadScenes().filter((s) => s.heldout).map((s) => s.id);
    expect(marked).toEqual(HELD);
  });
  it.each(HELD)('%s has no initial validator BLOCK', async (id) => {
    const scene = loadHeldoutScenes().find((s) => s.id === id)!;
    const { issues, unreachable } = await validate(scene);
    expect(issues.filter((i) => i.severity === 'BLOCK'), id).toEqual([]);
    expect(unreachable, id).toEqual([]);
  });
  it('rows of held-out scenes carry heldout: true, others do not, and the runner splits them', async () => {
    const held = await runScene(loadHeldoutScenes().find((s) => s.id === 'h31-3')!), plain = await runScene(loadScenes().find((s) => s.id === 's31-5')!);
    expect((held as { heldout?: boolean }).heldout).toBe(true);
    expect('heldout' in plain).toBe(false);
    const split = splitHeldout([held, plain]);
    expect(split.heldout.map((r) => r.id)).toEqual(['h31-3']);
    expect(split.tuning.map((r) => r.id)).toEqual(['s31-5']);
    expect(renderSheet('t', [held])).toContain('held-out');
  });
  it('--dry-run counts the held-out scenes only with --heldout', async () => {
    const out: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out.push(String(chunk)); return true; });
    vi.stubEnv('BENCH_HELDOUT', '');
    await main(['--dry-run']);
    const without = Number(/^(\d+) offline scenes/.exec(out.at(-1)!)![1]);
    await main(['--dry-run', '--heldout']);
    expect(Number(/^(\d+) offline scenes/.exec(out.at(-1)!)![1])).toBe(without + HELD.length);
  });
});

describe('AI-31 T5 ratings reasons', () => {
  it('parses a file with and without reasons; ratings are unchanged either way', () => {
    const plain = parseRatings({ version: 1, runId: 'r', ratings: { a: 'direct-use', b: 'unusable' } });
    expect(plain).toEqual({ ratings: { a: 'direct-use', b: 'unusable' }, reasons: {} });
    const withReasons = parseRatings({ version: 1, runId: 'r', ratings: { a: 'direct-use', b: 'unusable' },
      reasons: { b: { text: ' table far from the kitchen door ', ruleIds: ['dining.servingPath', ' '] }, a: { text: 'fine' } } });
    expect(withReasons.ratings).toEqual(plain.ratings);
    expect(withReasons.reasons).toEqual({ b: { text: 'table far from the kitchen door', ruleIds: ['dining.servingPath'] }, a: { text: 'fine' } });
    expect(reasonsWithoutRule(withReasons.reasons)).toEqual(['a']);
  });
  it('is tolerant: the legacy flat map, junk reasons and non-objects never throw', () => {
    expect(parseRatings({ a: 'small-fix' }).ratings).toEqual({ a: 'small-fix' });
    expect(parseRatings({ ratings: { a: 'x' }, reasons: { a: 'oops', b: { text: 3 }, c: null, d: { text: '' }, e: { text: 'ok', ruleIds: 'x' } } }).reasons).toEqual({ e: { text: 'ok' } });
    for (const junk of [null, undefined, 3, 'x', [], { reasons: 4 }]) expect(() => parseRatings(junk)).not.toThrow();
  });
  it('reads the owner file to the same ratings the arms readers see', () => {
    const path = resolve(REPO, 'docs/tasks/ai/AI-28-F0-ratings-owner.json');
    const raw = JSON.parse(readFileSync(path, 'utf8')) as { ratings?: Record<string, string> };
    expect(readRatings(path).ratings).toEqual(raw.ratings);
    expect(Object.keys(readRatings(path).reasons)).toEqual([]);
  });
  it('the sheet has a reason field and a rule-ids field per scene and downloads reasons only when present', async () => {
    const sheet = renderSheet('t', [await runScene(loadScenes().find((s) => s.id === 's31-5')!, false)]);
    expect(sheet).toContain('data-reason="s31-5"');
    expect(sheet).toContain('data-rules="s31-5"');
    expect(sheet).toContain('Object.keys(r).length?{reasons:r}:{}');
  });
});

describe('AI-31 T5 benchDiff', () => {
  const item = (id: string, x: number, z = 1, rotationY = 0, productId = 'p') => ({ id, productId, position: { x, y: 0, z }, rotationY });
  const row = (id: string, items: ReturnType<typeof item>[]) => ({ id, finalScene: { items } });
  const write = (name: string, body: unknown) => { const file = join(mkdtempSync(join(tmpdir(), 'benchdiff-')), name); writeFileSync(file, JSON.stringify(body)); return file; };
  it('lists scenes whose final pose changed, added and removed scenes, and ignores sub-tolerance noise', () => {
    const prev = write('prev.json', { meta: {}, results: [row('same', [item('a', 1)]), row('moved', [item('a', 1)]), row('turned', [item('a', 1)]), row('gone', [item('a', 1)]),
      row('noise', [item('a', 1)]), row('lost', [item('a', 1), item('b', 2)]), row('swapped', [item('a', 1)])] });
    const next = write('next.json', { meta: {}, results: [row('same', [item('a', 1)]), row('moved', [item('a', 1.5)]), row('turned', [item('a', 1, 1, 0.3)]),
      row('noise', [item('a', 1 + 1e-6)]), row('lost', [item('a', 1)]), row('swapped', [item('a', 1, 1, 0, 'q')]), row('fresh', [item('a', 1)])] });
    const diff = benchDiff(prev, next);
    expect(diff.changed.sort()).toEqual(['lost', 'moved', 'swapped', 'turned']);
    expect(diff.unchanged.sort()).toEqual(['noise', 'same']);
    expect(diff.added).toEqual(['fresh']);
    expect(diff.removed).toEqual(['gone']);
    expect(diff.details.lost).toEqual(['b: removed']);
  });
  it('accepts a bare results array and formats the owner rating of changed scenes; --diff --next prints without running', async () => {
    const prev = write('a.json', [row('a-owner', [item('a', 1)]), row('b-owner', [item('a', 1)])]);
    const next = write('b.json', [row('a-owner', [item('a', 2)]), row('b-owner', [item('a', 1)])]);
    const text = formatDiff(benchDiff(prev, next));
    expect(text).toContain('Re-rate (final layout changed): 1');
    expect(text).toContain('a-owner (owner: unusable)');
    expect(text).toContain('Unchanged: 1');
    const out: string[] = [];
    vi.spyOn(process.stdout, 'write').mockImplementation((chunk) => { out.push(String(chunk)); return true; });
    await main(['--diff', prev, '--next', next]);
    expect(out.join('')).toContain('a-owner (owner: unusable)');
  });
  it('the same results file against itself changes nothing', () => {
    const file = write('c.json', { results: [row('x', [item('a', 1)])] });
    expect(benchDiff(file, file)).toMatchObject({ changed: [], unchanged: ['x'] });
  });
});
