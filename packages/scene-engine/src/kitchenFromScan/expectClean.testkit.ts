/** Test-only (M9-1e-A §6): the common assertion every `kitchenFromScan` case must satisfy. */
import { expect } from 'vitest';
import {
  KitchenRunSchema,
  SceneDocumentSchema,
  emptyScene,
  type RoomDocument,
  type SceneDocument,
} from '@keyif/scene-schema';
import { allowedFinishIds, resolveConfig } from '../config';
import { applyRunPoses, layoutRuns } from '../runs/layout';
import { validateScene } from '../validation';
import { widthGridCm } from './decompose';
import type { KitchenFromScanInput, KitchenFromScanResult } from './types';

export function sceneOfResult(result: KitchenFromScanResult, existing: KitchenFromScanInput['existing'] = undefined): SceneDocument {
  return {
    ...emptyScene('room'),
    items: [...(existing?.items ?? []), ...result.items],
    kitchenRuns: [...(existing?.kitchenRuns ?? []), ...result.kitchenRuns],
    ...(result.capturedEdits.length ? { capturedEdits: result.capturedEdits } : {}),
  };
}

export function expectCleanKitchen(room: RoomDocument, input: KitchenFromScanInput, result: KitchenFromScanResult): void {
  expect(result.ok).toBe(true);
  const { templates, products } = input.catalog;
  const existing = input.existing;
  const scene = sceneOfResult(result, existing);

  // 1. Every run has a frame and no detach; every member has a derived pose.
  const layout = layoutRuns(room, scene, products, templates);
  for (const run of result.kitchenRuns) {
    const l = layout.runs.get(run.id)!;
    expect(l.frame, `run ${run.id} has a frame`).not.toBeNull();
    expect(l.detach).toBeUndefined();
    for (const m of l.members) {
      expect(m.derived, `${m.item.id} derived`).toBe(true);
      expect(m.pose).toBeDefined();
    }
  }

  // 2. The engine finds no CV3 BLOCK (and nothing else that blocks our items).
  const validation = validateScene(room, scene, products, { templates, skipWalkway: true });
  const ours = new Set(result.items.map((i) => i.id));
  expect(
    validation.issues.filter((i) => i.severity === 'BLOCK' && i.itemIds.some((id) => ours.has(id))),
    'no BLOCK on our items',
  ).toEqual([]);
  expect(result.validation.cv3Blocks).toEqual([]);

  // 3. Poses are final (idempotent); ids are unique; counts are within the limits.
  expect(applyRunPoses(room, scene, products, templates)).toBe(scene);
  const ids = scene.items.map((i) => i.id);
  expect(new Set(ids).size).toBe(ids.length);
  const runIds = (scene.kitchenRuns ?? []).map((r) => r.id);
  expect(new Set(runIds).size).toBe(runIds.length);
  expect(runIds.length).toBeLessThanOrEqual(8);
  expect(scene.items.filter((i) => i.runId !== undefined).length).toBeLessThanOrEqual(60);
  for (const id of ids) expect(id.length).toBeLessThanOrEqual(64);

  // 4. Every config resolves against its revision, widths are on the template grid (standard policy: a standard width,
  //    a filler width or the fixed panel).
  const policy = input.options?.widthPolicy ?? 'standard';
  for (const item of result.items) {
    const entry = templates.get(item.productId)!;
    const payload = entry.revisions.get(entry.currentRev)!;
    const resolved = resolveConfig(
      {
        productId: item.productId, rev: entry.currentRev, payload,
        finishes: allowedFinishIds(payload.finishKinds, entry.lineOptions, { includeHidden: false }),
        carcass: { moduleType: entry.moduleType, line: entry.lineCarcass },
      },
      item.config!, item.productId,
    );
    expect(resolved.ok, `${item.id} config ${JSON.stringify(resolved)}`).toBe(true);
    const w = Math.round(item.config!.width * 100);
    const grid = widthGridCm(payload.params.width, policy);
    const stepped = widthGridCm(payload.params.width, 'stepped');
    const isFiller = entry.moduleType === 'FILLER' || (entry.moduleType === 'WALL' && payload.options['panelOnly'] !== undefined);
    if (policy === 'standard') expect(isFiller || entry.moduleType === 'END_PANEL' || grid.includes(w), `${item.id} width ${w}`).toBe(true);
    else expect(entry.moduleType === 'END_PANEL' || stepped.includes(w), `${item.id} width ${w}`).toBe(true);
  }

  // 5. The output survives the schemas.
  expect(() => SceneDocumentSchema.parse(scene)).not.toThrow();
  for (const run of result.kitchenRuns) expect(() => KitchenRunSchema.parse(run)).not.toThrow();
}
