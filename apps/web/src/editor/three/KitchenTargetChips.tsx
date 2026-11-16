/**
 * CV3-05a §6.2 (05a3) — the palette's "Hedef seçin" mode: a 44 px "+" chip (DOM, projected from 3D) at every place the
 * chosen template may be inserted (`insertTargets`, at most 12). A tap inserts it there in one step. Each chip is named
 * like its row in the palette's list (review a11y M3), which is the way in without a pointer.
 */
import { Html } from '@react-three/drei';
import { useTranslation } from 'react-i18next';
import { useEditorStore } from '../editor.store';
import { insertAtTarget, targetName, useInsertTargets } from '../kitchenTargetUi';

export function KitchenTargetChips() {
  const { t } = useTranslation();
  const insert = useEditorStore((s) => s.kitchenInsert);
  const products = useEditorStore((s) => s.products);
  const scene = useEditorStore((s) => s.scene);
  const dragging = useEditorStore((s) => s.dragging);
  const targets = useInsertTargets();
  // Hidden while a drag is on (the targets are held until it ends).
  if (!insert || dragging) return null;
  const nameOf = (id: string) => products[scene?.items.find((i) => i.id === id)?.productId ?? '']?.name ?? '';
  return (
    <>
      {targets.map((target) => (
        <Html key={`${target.runId}:${target.at}:${target.t}`} position={target.position} center zIndexRange={[15, 10]}>
          <button
            type="button"
            data-testid={`kitchen-target-${target.at}`}
            aria-label={targetName(t, target, nameOf)}
            className="flex size-11 items-center justify-center rounded-full border-2 border-white bg-emerald-600 text-xl font-semibold text-white shadow-lg"
            onPointerDown={(e) => e.stopPropagation()}
            onClick={(e) => {
              e.stopPropagation();
              insertAtTarget(target, insert.productId);
            }}
          >
            <span aria-hidden>+</span>
          </button>
        </Html>
      ))}
    </>
  );
}
