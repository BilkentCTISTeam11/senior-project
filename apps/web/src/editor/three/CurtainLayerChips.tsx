import { ArrowDownToLine, ArrowUpToLine, FoldHorizontal, UnfoldHorizontal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { type PlacedItem } from '@keyif/scene-schema';
import { slotOccupantRole } from '@keyif/scene-engine';
import { dimsOf, useEditorStore } from '../editor.store';
import { ToolbarButton } from '../ToolbarButton';

/** The short layer names, back to front, for a rail of `n` layers (2: Arka, Ön; 3: Arka, Orta, Ön). */
export const layerShortKeys = (n: number): string[] =>
  n >= 3 ? ['backShort', 'middleShort', 'frontShort'] : n === 2 ? ['backShort', 'frontShort'] : ['backShort'];

/**
 * CV2-21c §5.2: the layer chips of the selection toolbar for a curtain that hangs on a layered rail: Arka · Orta · Ön show which layer the
 * selection is on and select that layer's curtain with one tap (so a hidden or back curtain needs no 3D pick); an empty layer is a chip with a
 * "+" that opens the perde picker scoped to it. "Öne al" and "Arkaya al" swap the curtain with its neighbour layer. Only with the layered-rail
 * flag on, and only for a curtain a rail slot names.
 */
export function CurtainLayerChips({ item }: { item: PlacedItem }) {
  const { t } = useTranslation();
  const enabled = useEditorStore((s) => s.curtainLayersEnabled);
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const select = useEditorStore((s) => s.select);
  const openPicker = useEditorStore((s) => s.openCurtainLayerPicker);
  const move = useEditorStore((s) => s.moveCurtainLayer);
  const setOpen = useEditorStore((s) => s.setCurtainLayerOpen);
  const rail = scene?.curtainRails?.find((r) => r.layers?.some((l) => l.itemId === item.id));
  if (!enabled || !scene || !rail?.layers || rail.layers.length < 2) return null;
  const occupant = slotOccupantRole(scene, dimsOf(products));
  const at = rail.layers.findIndex((l) => l.itemId === item.id);
  const names = layerShortKeys(rail.layers.length);
  const open = (rail.layers[at]?.open ?? 0) > 0;
  return (
    <>
      <div role="group" aria-label={t('editor.curtainRail.layers.chips')} className="flex items-center gap-1" data-testid="curtain-layer-chips">
        {rail.layers.map((layer, k) => {
          const live = layer.itemId !== undefined && occupant(layer.itemId) !== null;
          const name = t(`editor.curtainRail.layers.${names[k]}`);
          const base = 'flex h-8 min-w-11 items-center justify-center rounded-md px-2 text-xs max-md:h-11 pointer-coarse:h-11';
          return live ? (
            <button
              key={k}
              type="button"
              data-layer={k}
              aria-pressed={k === at}
              onClick={() => select(layer.itemId!)}
              className={`${base} ${k === at ? 'bg-ink-200 font-medium text-ink-900 ring-1 ring-inset ring-ink-400' : 'text-ink-700 hover:bg-ink-100'}`}
            >
              {name}
            </button>
          ) : (
            <button
              key={k}
              type="button"
              data-layer={k}
              data-empty="true"
              aria-label={`${t('editor.curtainRail.layers.add')}: ${name}`}
              onClick={() => openPicker(rail.id, k)}
              className={`${base} border border-dashed border-ink-300 text-ink-500 hover:bg-ink-100`}
            >
              + {name}
            </button>
          );
        })}
      </div>
      {/* CV2-21d: Açık / Kapalı of this layer's curtain: pressed = open. */}
      {at >= 0 && (
        <ToolbarButton label={t('editor.curtainRail.layers.toggleOpen')} pressed={open} onClick={() => setOpen(rail.id, at, open ? 0 : 1)}>
          {open ? <UnfoldHorizontal className="size-4" aria-hidden /> : <FoldHorizontal className="size-4" aria-hidden />}
        </ToolbarButton>
      )}
      {at >= 0 && at < rail.layers.length - 1 && (
        <ToolbarButton label={t('editor.curtainRail.layers.forward')} onClick={() => move(item.id, 'forward')}>
          <ArrowUpToLine className="size-4" aria-hidden />
        </ToolbarButton>
      )}
      {at > 0 && (
        <ToolbarButton label={t('editor.curtainRail.layers.backward')} onClick={() => move(item.id, 'backward')}>
          <ArrowDownToLine className="size-4" aria-hidden />
        </ToolbarButton>
      )}
    </>
  );
}
