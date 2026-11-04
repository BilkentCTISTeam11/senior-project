/** CV3-04 §8.2 (M1): the one memoised run-parts selector and its key. */
import { describe, expect, it } from 'vitest';
import { runMemoryOf } from '@keyif/scene-engine';
import type { PlacedItem, SceneDocument } from '@keyif/scene-schema';
import { runPartsComputations, runPartsFor } from './runs';
import { dimsOf } from './editor.store';
import { lineCatalog, lineProducts, PERF_RUNS_ROOM, perfRunsScene } from './three/cabinetTestKit';
import { product, sink } from './recessTestKit';

const templates = lineCatalog();
const products = Object.fromEntries(
  [...lineProducts(), product('chair', { width: 0.5, depth: 0.5, height: 0.9, anchorType: 'FLOOR' }), product('vase', { width: 0.1, depth: 0.1, height: 0.3 }), sink('basin', { width: 0.5, depth: 0.4 })].map((p) => [p.id, p]),
);
const dims = dimsOf(products);
const free = (id: string, productId: string, extra: Partial<PlacedItem> = {}): PlacedItem => ({
  id, productId, variantId: null, assetVersion: 1, position: { x: 2, y: 0, z: 2 }, rotationY: 0, anchor: 'FLOOR', origin: 'MANUAL', ...extra,
});
const withItems = (scene: SceneDocument, map: (i: PlacedItem) => PlacedItem): SceneDocument => ({ ...scene, items: scene.items.map(map) });
const count = () => runPartsComputations.count;

describe('runPartsFor (CV3-04 §8.2)', () => {
  const vase = free('vase', 'vase', { anchor: 'SURFACE', parentItemId: 'perf-03', position: { x: 1.7, y: 0.86, z: 0.3 } });
  const basin = free('basin', 'basin', { anchor: 'SURFACE', parentItemId: 'perf-03', position: { x: 1.9, y: 0.86, z: 0.3 } });
  const base: SceneDocument = { ...perfRunsScene(), items: [...perfRunsScene().items, free('chair', 'chair'), vase, basin] };

  it('computes once per scene and recomputes only for what the parts read', () => {
    const start = count();
    const first = runPartsFor(PERF_RUNS_ROOM, base, templates, dims);
    expect(count()).toBe(start + 1);
    expect(first.result.runs.size).toBe(6);
    expect(first.runLines.map((l) => l.runId).sort()).toEqual(['perf-run-b0', 'perf-run-b1', 'perf-run-b3', 'perf-run-w0', 'perf-run-w1', 'perf-run-w3']);
    // The same scene object, a free item moved, a non-recess guest (a vase) moved on a member: no recompute.
    expect(runPartsFor(PERF_RUNS_ROOM, base, templates, dims)).toBe(first);
    expect(runPartsFor(PERF_RUNS_ROOM, withItems(base, (i) => (i.id === 'chair' ? { ...i, position: { ...i.position, x: 2.5 } } : i)), templates, dims)).toBe(first);
    expect(runPartsFor(PERF_RUNS_ROOM, withItems(base, (i) => (i.id === 'vase' ? { ...i, position: { ...i.position, x: 1.6 } } : i)), templates, dims)).toBe(first);
    expect(count()).toBe(start + 1);
    // A recess guest moved on a member (its hole moves): recompute.
    expect(runPartsFor(PERF_RUNS_ROOM, withItems(base, (i) => (i.id === 'basin' ? { ...i, position: { ...i.position, x: 2.0 } } : i)), templates, dims)).not.toBe(first);
    // A member's finish, a run field: recompute.
    expect(runPartsFor(PERF_RUNS_ROOM, withItems(base, (i) => (i.id === 'perf-02' ? { ...i, config: { ...i.config!, frontFinish: 'walnut' } } : i)), templates, dims)).not.toBe(first);
    const run = { ...base, kitchenRuns: base.kitchenRuns!.map((r) => (r.id === 'perf-run-b0' ? { ...r, worktop: { finish: 'white-quartz' } } : r)) };
    expect(runPartsFor(PERF_RUNS_ROOM, run, templates, dims).runLines.find((l) => l.runId === 'perf-run-b0')!.worktop!.finish).toBe('white-quartz');
    // Another room object: recompute.
    expect(runPartsFor({ ...PERF_RUNS_ROOM }, base, templates, dims)).not.toBe(first);
  });

  it('04c review 6: a slot guest changes nothing; a new memory (save) and new dims recompute; undo hits the per-scene cache', () => {
    const slotGuest = free('oven', 'chair', { slot: { hostItemId: 'perf-07', key: 'firin' } });
    const scene: SceneDocument = { ...base, items: [...base.items, slotGuest] };
    const first = runPartsFor(PERF_RUNS_ROOM, scene, templates, dims);
    const start = count();
    expect(runPartsFor(PERF_RUNS_ROOM, withItems(scene, (i) => (i.id === 'oven' ? { ...i, position: { ...i.position, x: 0.5 } } : i)), templates, dims)).toBe(first);
    expect(count()).toBe(start);
    // A save gives the baseline a new run memory: one recompute, as on the server.
    const saved = runPartsFor(PERF_RUNS_ROOM, scene, templates, dims, runMemoryOf(scene));
    expect(saved).not.toBe(first);
    expect(count()).toBe(start + 1);
    // Reloaded products give new dims: one recompute with the same parts (no GPU rebuild: the parts are equal).
    const reloaded = runPartsFor(PERF_RUNS_ROOM, scene, templates, new Map(dims));
    expect(reloaded).not.toBe(first);
    expect(JSON.stringify([...reloaded.result.runs])).toBe(JSON.stringify([...first.result.runs]));
    // Undo: back to an earlier scene object (same inputs) after an edit: answered from that scene's own cache entry.
    const a: SceneDocument = { ...scene };
    const aParts = runPartsFor(PERF_RUNS_ROOM, a, templates, dims);
    const b = withItems(a, (i) => (i.id === 'perf-02' ? { ...i, config: { ...i.config!, frontFinish: 'grey-light' } } : i));
    expect(runPartsFor(PERF_RUNS_ROOM, b, templates, dims)).not.toBe(aParts);
    const before = count();
    expect(runPartsFor(PERF_RUNS_ROOM, a, templates, dims)).toBe(aParts);
    expect(count()).toBe(before);
  });

  it('an empty selection without runs or a room', () => {
    expect(runPartsFor(null, perfRunsScene(), templates, dims).result.runs.size).toBe(0);
    expect(runPartsFor(PERF_RUNS_ROOM, { ...perfRunsScene(), kitchenRuns: [] }, templates, dims).runLines).toEqual([]);
  });
});
