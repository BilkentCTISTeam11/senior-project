/**
 * CV3-05a3 review (a11y M3, mn7) — the insert targets of "Hedef seçin" as the UI reads them: one memoised list (the 3D "+"
 * chips and the palette's button list share it), named for people who cannot see the chips, and a single way to insert at
 * one (so both give the same result and move focus to the new module's row).
 */
import { useMemo } from 'react';
import type { TFunction } from 'i18next';
import type { PlacedItem, SceneDocument } from '@keyif/scene-schema';
import { layoutRuns, runKindAccepts } from '@keyif/scene-engine';
import { neighbourFor } from './kitchenLook';
import type { RunRefusal } from './kitchen';
import { dimsOf, useEditorStore, type EditorState } from './editor.store';
import { insertTargets, type InsertTarget } from './kitchenTargets';

/**
 * The scene the targets are computed from: held still while a drag or a stepper chain is in progress (mn7).
 * Note: this selector writes the module-level `held` (a side effect). `insertModule` flushes the chain and validates, so a stale
 * target gives a refusal or a slightly different place, never a corrupt scene (re-review N4).
 */
let held: SceneDocument | null = null;
const selectTargetScene = (s: Pick<EditorState, 'scene' | 'dragging' | 'runSteps'>): SceneDocument | null => {
  if (!(s.dragging || s.runSteps) || !held) held = s.scene;
  return held;
};

export function useInsertTargets(): InsertTarget[] {
  const insert = useEditorStore((s) => s.kitchenInsert);
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore(selectTargetScene);
  const templates = useEditorStore((s) => s.templates);
  const products = useEditorStore((s) => s.products);
  const memory = useEditorStore((s) => s.customFurnitureBaseline.runPoses);
  return useMemo(
    () => (insert && room && scene ? insertTargets(room, scene, templates, dimsOf(products), insert.productId, products[insert.productId]?.width, memory) : []),
    [insert, room, scene, templates, products, memory],
  );
}

/** "Dizi 1, Alt, sonuna, 60 cm" / "Buzdolabı ile Evye dolabı arasındaki boşluğa, 45 cm". */
export function targetName(t: TFunction, target: InsertTarget, nameOf: (id: string) => string): string {
  const cm = Math.round(target.width * 100);
  const run = t('editor.kitchen.module.runLabel', { n: target.runNumber, kind: t(`editor.kitchen.module.kind.${target.kind}`) });
  if (target.at === 'gap' && target.prev && target.next) return t('editor.kitchen.palette.target.between', { a: nameOf(target.prev), b: nameOf(target.next), cm });
  if (target.at === 'gap') return t('editor.kitchen.palette.target.gap', { run, cm });
  return t(target.at === 'fixed' ? 'editor.kitchen.palette.target.start' : 'editor.kitchen.palette.target.end', { run, cm });
}

/** Inserts the chosen template at a target in one checked step; on success leaves "Hedef seçin" and focuses the new row. */
export function insertAtTarget(target: InsertTarget, productId: string): boolean {
  const s = useEditorStore.getState();
  const r = s.insertModule(target.runId, productId, target.t, target.width);
  if (!r.ok) return false;
  s.setKitchenInsert(null);
  const id = r.ids?.[0];
  if (id) {
    s.select(id);
    s.focusKitchen(id);
  }
  return true;
}

export type ChooseResult = 'inserted' | 'target' | 'noPlace' | 'refused';

/** Where "Modül ekle" would put a module right now when a run member is selected: the run, the point and the neighbour it copies. */
export interface InsertPoint {
  runId: string;
  runKind: 'BASE' | 'WALL';
  at: number;
  neighbour?: { item: PlacedItem; height: number };
}

export function selectedInsertPoint(s: Pick<EditorState, 'selectedId' | 'scene' | 'room' | 'products' | 'templates'>): InsertPoint | null {
  const member = s.selectedId ? s.scene?.items.find((i) => i.id === s.selectedId && i.runId !== undefined && i.slot === undefined) : undefined;
  if (!member || !s.room || !s.scene) return null;
  const run = s.scene.kitchenRuns?.find((r) => r.id === member.runId);
  if (!run) return null;
  const l = layoutRuns(s.room, s.scene, dimsOf(s.products), s.templates).runs.get(run.id);
  const m = l?.members.find((x) => x.item.id === member.id);
  if (!l || !m) return null;
  // The far side of the selected member, in t; the neighbour is the SAME rule `insertModule` applies (review web M1).
  const n = neighbourFor(l.members, m.t1);
  return { runId: run.id, runKind: run.kind, at: m.t1, ...(n ? { neighbour: { item: n.item, height: n.height } } : {}) };
}

export interface ChooseOutcome {
  result: ChooseResult;
  /** The store's refusal when `result` is `refused`. */
  refusal?: RunRefusal;
}

const placesFor = (s: EditorState, productId: string) =>
  s.room && s.scene ? insertTargets(s.room, s.scene, s.templates, dimsOf(s.products), productId, s.products[productId]?.width, s.customFurnitureBaseline.runPoses) : [];

/** "Hedef seçin" for `productId`, announced (the picker that named it is gone): "{name} · yer seçin". */
function startTargetMode(s: EditorState, productId: string) {
  s.setKitchenInsert({ productId });
  s.announceRun('editor.kitchen.modulePicker.pickPlace', { name: s.products[productId]?.name ?? productId });
}

/**
 * CV3-05a5c: a module card was chosen. A selected run member whose run accepts the module gets it right after it
 * (`inserted`, focus on the new row, a pending "Hedef seçin" is replaced). A store refusal falls back to the target list when
 * the engine offers a place elsewhere (`target`), else `refused` with the refusal. Without an insert point "Hedef seçin" starts
 * (`target`) when there is a place, else `noPlace`.
 */
export function chooseModule(productId: string): ChooseOutcome {
  const s = useEditorStore.getState();
  const entry = s.templates.get(productId);
  const point = selectedInsertPoint(s);
  if (point && entry && runKindAccepts(point.runKind, entry.moduleType)) {
    const r = s.insertModule(point.runId, productId, point.at);
    if (r.ok) {
      s.setKitchenInsert(null);
      if (r.ids?.[0]) {
        s.select(r.ids[0]);
        s.focusKitchen(r.ids[0]);
      }
      return { result: 'inserted' };
    }
    const refusal = r.refusal;
    if (placesFor(s, productId).length) {
      startTargetMode(s, productId);
      return { result: 'target', ...(refusal ? { refusal } : {}) };
    }
    return { result: 'refused', ...(refusal ? { refusal } : {}) };
  }
  if (!placesFor(s, productId).length) return { result: 'noPlace' };
  startTargetMode(s, productId);
  return { result: 'target' };
}
