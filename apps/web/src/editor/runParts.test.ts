/** CV3-04 §8.2 (M1): the one memoised run-parts selector and its key. */
import { describe, expect, it } from 'vitest';
import type { PlacedItem, SceneDocument } from '@keyif/scene-schema';
import { runPartsComputations, runPartsFor } from './runs';
import { dimsOf } from './editor.store';
import { lineCatalog, lineProducts, PERF_RUNS_ROOM, perfRunsScene } from './three/cabinetTestKit';
import { product } from './recessTestKit';

const templates = lineCatalog();
const products = Object.fromEntries([...lineProducts(), product('chair', { width: 0.5, depth: 0.5, height: 0.9 })].map((p) => [p.id, p]));
const dims = dimsOf(products);
const chair: PlacedItem = { id: 'chair', productId: 'chair', variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL' };
const withItems = (scene: SceneDocument, map: (i: PlacedItem) => PlacedItem): SceneDocument => ({ ...scene, items: scene.items.map(map) });

describe('runPartsFor (CV3-04 §8.2)', () => {
  it('computes once per scene and recomputes only for what the parts read', () => {
    const base: SceneDocument = { ...perfRunsScene(), items: [...perfRunsScene().items, chair] };
    const count = () => runPartsComputations.count;
    const start = count();
    const first = runPartsFor(PERF_RUNS_ROOM, base, templates, dims);
    expect(count()).toBe(start + 1);
    expect(first.result.runs.size).toBe(6);
    expect(first.runLines.map((l) => l.runId).sort()).toEqual(['perf-run-b0', 'perf-run-b1', 'perf-run-b3', 'perf-run-w0', 'perf-run-w1', 'perf-run-w3']);
    // The same scene object, and a free item moved: no recompute.
    expect(runPartsFor(PERF_RUNS_ROOM, base, templates, dims)).toBe(first);
    const moved = withItems(base, (i) => (i.id === 'chair' ? { ...i, position: { ...i.position, x: 2.5 } } : i));
    expect(runPartsFor(PERF_RUNS_ROOM, moved, templates, dims)).toBe(first);
    expect(count()).toBe(start + 1);
    // A member's finish, a member's size, a run field, a recess guest's move: recompute.
    const finish = withItems(base, (i) => (i.id === 'perf-02' ? { ...i, config: { ...i.config!, frontFinish: 'walnut' } } : i));
    expect(runPartsFor(PERF_RUNS_ROOM, finish, templates, dims)).not.toBe(first);
    const run = { ...base, kitchenRuns: base.kitchenRuns!.map((r) => (r.id === 'perf-run-b0' ? { ...r, worktop: { finish: 'white-quartz' } } : r)) };
    expect(runPartsFor(PERF_RUNS_ROOM, run, templates, dims).runLines.find((l) => l.runId === 'perf-run-b0')!.worktop!.finish).toBe('white-quartz');
    const guest: PlacedItem = { ...chair, id: 'g', anchor: 'SURFACE', parentItemId: 'perf-03', position: { x: 1.9, y: 0.86, z: 0.3 } };
    const withGuest = { ...base, items: [...base.items, guest] };
    const a = runPartsFor(PERF_RUNS_ROOM, withGuest, templates, dims);
    const b = runPartsFor(PERF_RUNS_ROOM, withItems(withGuest, (i) => (i.id === 'g' ? { ...i, position: { ...i.position, x: 2.0 } } : i)), templates, dims);
    expect(b).not.toBe(a);
    // Another catalogue or room object: recompute.
    expect(runPartsFor({ ...PERF_RUNS_ROOM }, base, templates, dims)).not.toBe(first);
  });

  it('an empty selection without runs or a room', () => {
    expect(runPartsFor(null, perfRunsScene(), templates, dims).result.runs.size).toBe(0);
    expect(runPartsFor(PERF_RUNS_ROOM, { ...perfRunsScene(), kitchenRuns: [] }, templates, dims).runLines).toEqual([]);
  });
});
