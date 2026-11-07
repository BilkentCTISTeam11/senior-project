/**
 * CV3-05a §6.2 (05a3) — the palette's "Hedef seçin" mode: a 44 px "+" chip (DOM, projected from 3D) at every place the
 * chosen template may be inserted (`insertTargets`, at most 12). A tap inserts it there in one step.
 */
import { Html } from '@react-three/drei';
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { dimsOf, useEditorStore } from '../editor.store';
import { insertTargets } from '../kitchenTargets';

export function KitchenTargetChips() {
  const { t } = useTranslation();
  const insert = useEditorStore((s) => s.kitchenInsert);
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  const templates = useEditorStore((s) => s.templates);
  const products = useEditorStore((s) => s.products);
  const memory = useEditorStore((s) => s.customFurnitureBaseline.runPoses);
  const dragging = useEditorStore((s) => s.dragging);
  const targets = useMemo(
    () => (insert && room && scene && !dragging ? insertTargets(room, scene, templates, dimsOf(products), insert.productId, products[insert.productId]?.width, memory) : []),
    [insert, room, scene, templates, products, memory, dragging],
  );
  if (!insert) return null;
  return (
    <>
      {targets.map((target) => (
        <Html key={`${target.runId}:${target.at}:${target.t}`} position={target.position} center zIndexRange={[15, 10]}>
          <button
            type="button"
            data-testid={`kitchen-target-${target.at}`}
            aria-label={t('editor.kitchen.palette.insertHere', { cm: Math.round(target.width * 100) })}
            className="flex size-11 items-center justify-center rounded-full border-2 border-white bg-emerald-600 text-xl font-semibold text-white shadow-lg"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              const s = useEditorStore.getState();
              const r = s.insertModule(target.runId, insert.productId, target.t, target.width);
              if (r.ok) {
                s.setKitchenInsert(null);
                if (r.ids?.[0]) s.select(r.ids[0]);
              }
            }}
          >
            +
          </button>
        </Html>
      ))}
    </>
  );
}
