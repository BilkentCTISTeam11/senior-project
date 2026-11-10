import { ArrowDownToLine, ArrowUpToLine } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type CurtainRail, type RoomDocument } from '@keyif/scene-schema';
import { effectiveProduct, openingOfRail, slotOccupantRole, splitLegacyStack } from '@keyif/scene-engine';
import { Button } from '../../components/ui/Button';
import { Chip, ChipRow } from '../../components/ui/Chip';
import { dimsOf, railCurtainsOf, useEditorStore } from '../editor.store';

const COUNT_KEYS = ['one', 'two', 'three'] as const;

/** The long layer names, front first, the way the user sees the stack (§5.1). */
const layerKey = (n: number, k: number): string => {
  if (n >= 3) return ['back', 'middle', 'front'][k]!;
  return n === 2 ? ['backShort', 'frontShort'][k]! : 'single';
};

/**
 * CV2-21c §5.1: the "Katmanlar" block of the rail card (only with `features.curtainLayers`): the layer count chips (Tek / Çift / Üç), one row
 * per layer (front first) with the curtain's thumbnail and name or "Boş", Perde ekle / Değiştir / Kaldır, Öne al / Arkaya al, the legacy-stack
 * notice with "Katmanlara ayır", and the stack-back hint. A shrink that would delete curtains asks first.
 */
export function CurtainLayerControls({ rail, room }: { rail: CurtainRail; room: RoomDocument }) {
  const { t } = useTranslation();
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const setCount = useEditorStore((s) => s.setCurtainRailLayerCount);
  const split = useEditorStore((s) => s.splitCurtainStack);
  const swap = useEditorStore((s) => s.swapCurtainLayers);
  const setOpen = useEditorStore((s) => s.setCurtainLayerOpen);
  const openPicker = useEditorStore((s) => s.openCurtainLayerPicker);
  const startReplace = useEditorStore((s) => s.startReplace);
  const removeItem = useEditorStore((s) => s.removeItem);
  const [pending, setConfirm] = useState<{ count: number; target: number; signature: string } | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const layerSignature = JSON.stringify(rail.layers ?? null);
  // The confirm names a shrink of THESE layers: it is shown only while they are unchanged (an undo or another edit drops it).
  const confirm = pending && pending.signature === layerSignature ? pending : null;
  // Focus moves to the danger button when the confirm shows, and back to the count chip it came from when it closes.
  useEffect(() => {
    if (confirm) confirmButton.current?.focus();
  }, [confirm]);
  const closeConfirm = () => {
    const target = confirm?.target;
    setConfirm(null);
    if (target) queueMicrotask(() => root.current?.querySelector<HTMLElement>(`[data-count-chip="${target}"]`)?.focus());
  };
  const layers = rail.layers;
  const count = layers?.length ?? 1;
  const occupant = useMemo(() => (scene ? slotOccupantRole(scene, dimsOf(products)) : () => null), [scene, products]);
  // The curtains of a legacy rail that hang over each other (a split has something to do): the store's own reading of the rail's curtains.
  const stack = useMemo(
    () => (layers || !scene ? 0 : (splitLegacyStack(rail, railCurtainsOf(scene, room, products, rail))?.assigned.length ?? 0)),
    [layers, scene, products, rail, room],
  );
  // A drape on a rail no longer than its window plus 0.30 m: the stack-back hint (§2).
  const owner = openingOfRail(rail, room.openings);
  const hasDrape = (layers ?? []).some((l) => l.itemId !== undefined && ['DRAPE', 'BLACKOUT'].includes(occupant(l.itemId) ?? ''));
  const showStackBack = Boolean(owner) && hasDrape && rail.length <= (owner?.width ?? 0) + 0.3 + 1e-6;

  const choose = (target: number) => {
    if (target === count && layers) return;
    if (!layers && target === 1) return;
    setConfirm(null);
    const out = setCount(rail.id, target);
    if (!out.ok && out.reason === 'CONFIRM') setConfirm({ count: Number(out.params?.count ?? 0), target, signature: layerSignature });
  };

  return (
    <div ref={root} className="mt-3 border-t border-ink-200 pt-3" data-testid="curtain-layer-controls">
      <p className="text-xs text-ink-500">{t('editor.curtainRail.layers.title')}</p>
      <p className="mt-1 text-xs text-ink-500">{t('editor.curtainRail.layers.count')}</p>
      <ChipRow className="mt-1">
        {COUNT_KEYS.map((key, index) => (
          <Chip key={key} active={count === index + 1} data-count-chip={index + 1} onClick={() => choose(index + 1)}>
            {t(`editor.curtainRail.layers.${key}`)}
          </Chip>
        ))}
      </ChipRow>
      {confirm && (
        <div className="mt-2 flex flex-wrap items-center gap-2" role="alert" data-testid="curtain-layer-confirm">
          <span className="min-w-0 basis-full text-sm text-ink-700 sm:basis-auto">
            {t('editor.curtainRail.layers.shrinkConfirm', { count: confirm.count })}
          </span>
          <div className="flex shrink-0 flex-nowrap items-center gap-2">
            <Button
              ref={confirmButton}
              size="sm"
              variant="danger"
              onClick={() => {
                setCount(rail.id, confirm.target, { confirmed: true });
                closeConfirm();
              }}
            >
              {t('editor.curtainRail.layers.confirmRemove')}
            </Button>
            <Button size="sm" variant="ghost" onClick={closeConfirm}>
              {t('common.cancel')}
            </Button>
          </div>
        </div>
      )}
      {stack >= 2 && (
        <div className="mt-2 rounded-md bg-amber-50 p-2 text-sm text-ink-800" data-testid="curtain-layer-legacy">
          <p>{t('editor.curtainRail.layers.legacyStack', { count: stack })}</p>
          <Button size="sm" variant="secondary" className="mt-2" onClick={() => split(rail.id)}>
            {t('editor.curtainRail.layers.split')}
          </Button>
        </div>
      )}
      {layers && (
        <ul className="mt-2 flex flex-col gap-2" data-testid="curtain-layer-rows">
          {[...layers.keys()].reverse().map((k) => {
            const slot = layers[k]!;
            const live = slot.itemId !== undefined && occupant(slot.itemId) !== null;
            const item = live ? scene?.items.find((i) => i.id === slot.itemId) : undefined;
            const product = item ? effectiveProduct(item, products[item.productId]) : undefined;
            const label = t(`editor.curtainRail.layers.${layerKey(layers.length, k)}`);
            return (
              <li key={k} data-layer={k} data-filled={live ? 'true' : 'false'} className="flex flex-col gap-1 rounded-md border border-ink-200 p-2">
                <div className="flex min-w-0 items-center gap-2">
                  {product?.thumbnailUrl ? (
                    <img src={product.thumbnailUrl} alt="" className="size-8 shrink-0 rounded object-cover" />
                  ) : (
                    <span className="size-8 shrink-0 rounded bg-ink-100" aria-hidden />
                  )}
                  <div className="min-w-0">
                    <p className="text-xs text-ink-500">{label}</p>
                    <p className="truncate text-sm text-ink-900">{live && product ? product.name : t('editor.curtainRail.layers.empty')}</p>
                  </div>
                </div>
                <div className="flex flex-wrap items-center gap-2" data-testid="curtain-layer-actions">
                  {live && item ? (
                    <>
                      <Button size="sm" variant="secondary" className="min-h-11" onClick={() => startReplace(item.id)}>
                        {t('editor.curtainRail.layers.change')}
                      </Button>
                      <Button size="sm" variant="ghost" className="min-h-11" onClick={() => removeItem(item.id)}>
                        {t('editor.curtainRail.layers.remove')}
                      </Button>
                    </>
                  ) : (
                    <Button size="sm" variant="secondary" className="min-h-11" onClick={() => openPicker(rail.id, k)}>
                      {t('editor.curtainRail.layers.add')}
                    </Button>
                  )}
                  {live && (layers.length ?? 0) >= 2 && (
                    // CV2-21d: Kapalı / Açık of this layer's curtain (two chips: the state is always readable).
                    <div role="group" aria-label={t('editor.curtainRail.layers.toggleOpen')} className="basis-full">
                    <ChipRow>
                      {([0, 1] as const).map((value) => (
                        <Chip
                          key={value}
                          active={((slot.open ?? 0) > 0 ? 1 : 0) === value}
                          data-open-chip={value}
                          className="min-h-11"
                          onClick={() => setOpen(rail.id, k, value)}
                        >
                          {t(value ? 'editor.curtainRail.layers.open' : 'editor.curtainRail.layers.closed')}
                        </Chip>
                      ))}
                    </ChipRow>
                    </div>
                  )}
                  {live && (
                    <div className="ml-auto flex flex-nowrap items-center gap-1">
                      <button
                        type="button"
                        aria-label={`${t('editor.curtainRail.layers.forward')} · ${t('editor.curtainRail.layers.layerOf', { layer: label, name: product?.name ?? '' })}`}
                        title={t('editor.curtainRail.layers.forward')}
                        disabled={k === layers.length - 1}
                        onClick={() => swap(rail.id, k, k + 1)}
                        className="flex size-11 items-center justify-center rounded-md text-ink-700 hover:bg-ink-100 disabled:opacity-40"
                      >
                        <ArrowUpToLine className="size-4" aria-hidden />
                      </button>
                      <button
                        type="button"
                        aria-label={`${t('editor.curtainRail.layers.backward')} · ${t('editor.curtainRail.layers.layerOf', { layer: label, name: product?.name ?? '' })}`}
                        title={t('editor.curtainRail.layers.backward')}
                        disabled={k === 0}
                        onClick={() => swap(rail.id, k, k - 1)}
                        className="flex size-11 items-center justify-center rounded-md text-ink-700 hover:bg-ink-100 disabled:opacity-40"
                      >
                        <ArrowDownToLine className="size-4" aria-hidden />
                      </button>
                    </div>
                  )}
                </div>
              </li>
            );
          })}
        </ul>
      )}
      {showStackBack && <p className="mt-2 text-xs text-ink-500">{t('editor.curtainRail.layers.stackBack')}</p>}
    </div>
  );
}

