/**
 * CV3-05a3 review (a11y M3, mn7) — the insert targets of "Hedef seçin" as the UI reads them: one memoised list (the 3D "+"
 * chips and the palette's button list share it), named for people who cannot see the chips, and a single way to insert at
 * one (so both give the same result and move focus to the new module's row).
 */
import { useMemo } from 'react';
import type { TFunction } from 'i18next';
import type { SceneDocument } from '@keyif/scene-schema';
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
