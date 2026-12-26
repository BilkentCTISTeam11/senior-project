import { type RefObject, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type CurtainRail } from '@keyif/scene-schema';
import { effectiveProduct, railMount } from '@keyif/scene-engine';
import { Button } from '../../components/ui/Button';
import { curtainsOnRail, useEditorStore } from '../editor.store';
import { orphanRails } from '../curtainRailOwner';

/**
 * Removes a rail (57-D). One that carries curtains asks first, because the curtains go with it: the question is announced and takes the focus,
 * "Vazgeç" gives it back. After the removal this part is gone, so `onRemoved` lets the caller put the focus somewhere (GENEL-19).
 */
export function CurtainRailRemove({ rail, onRemoved, describedBy }: { rail: CurtainRail; onRemoved: () => void; describedBy?: string }) {
  const { t } = useTranslation();
  const removeCurtainRail = useEditorStore((s) => s.removeCurtainRail);
  const hanging = useEditorStore((s) => (s.scene && s.room ? curtainsOnRail(s.scene, s.room, s.products, rail.id).length : 0));
  const [confirming, setConfirming] = useState(false);
  const removeButton = useRef<HTMLButtonElement>(null);
  const confirmButton = useRef<HTMLButtonElement>(null);
  const asking = confirming && hanging > 0;
  const removeText = t(railMount(rail) === 'CEILING' ? 'editor.curtainRail.removeCeiling' : 'editor.curtainRail.removeWall');
  useEffect(() => {
    if (asking) confirmButton.current?.focus();
  }, [asking]);
  const remove = () => {
    removeCurtainRail(rail.id);
    // A refused removal (the editor is locked) moves no focus.
    if (!useEditorStore.getState().scene?.curtainRails?.some((r) => r.id === rail.id)) onRemoved();
  };
  const cancel = () => {
    setConfirming(false);
    queueMicrotask(() => removeButton.current?.focus());
  };
  if (asking)
    return (
      <div className="mt-2 flex flex-wrap items-center gap-2" role="alert">
        <span className="min-w-0 basis-full text-sm text-ink-700 sm:basis-auto">
          {t('editor.curtainRail.confirmRemove', { count: hanging })}
        </span>
        {/* The two actions stay on one line, even at phone width; the group's name says what "Kaldır" removes. */}
        <div className="flex shrink-0 flex-nowrap items-center gap-2" role="group" aria-label={removeText} data-testid="curtain-rail-confirm-actions">
          <Button ref={confirmButton} size="sm" variant="danger" className="min-h-11" onClick={remove}>
            {t('editor.curtainRail.confirm')}
          </Button>
          <Button size="sm" variant="ghost" className="min-h-11" onClick={cancel}>
            {t('common.cancel')}
          </Button>
        </div>
      </div>
    );
  return (
    <Button
      ref={removeButton}
      size="sm"
      variant="ghost"
      className="mt-2 min-h-11"
      aria-describedby={describedBy}
      onClick={() => (hanging > 0 ? setConfirming(true) : remove())}
    >
      {removeText}
    </Button>
  );
}

/**
 * GENEL-19: the rails no opening card shows, after the openings: a rail stays when its window is deleted (CV2-16d0), and this is where it can be
 * removed. Length, place and curtain tell two of them on one wall apart. `heading` takes the focus when the last one is gone.
 */
export function OrphanRailCards({ heading }: { heading: RefObject<HTMLElement | null> }) {
  const { t } = useTranslation();
  const id = useId();
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const root = useRef<HTMLDivElement>(null);
  const removed = useRef(false);
  const orphans = room && scene ? orphanRails(scene, room, products) : [];
  useEffect(() => {
    if (!removed.current) return;
    removed.current = false;
    (root.current?.querySelector('button') ?? heading.current)?.focus();
  }, [orphans.length, heading]);
  if (!room || !scene || orphans.length === 0) return null;
  return (
    <div ref={root} className="space-y-3">
      {orphans.map(({ rail, overOpening }) => {
        const curtains = curtainsOnRail(scene, room, products, rail.id).flatMap((itemId) => {
          const item = scene.items.find((i) => i.id === itemId);
          return (item && effectiveProduct(item, products[item.productId])?.name) ?? [];
        });
        return (
          <section key={rail.id} data-testid="orphan-rail-card" className="rounded-xl border border-ink-200 bg-ink-50 p-3">
            <div id={`${id}-${rail.id}`}>
              <p className="text-[13px] font-semibold">
                {t(railMount(rail) === 'CEILING' ? 'editor.curtainRail.mountCeiling' : 'editor.curtainRail.mountWall')}
                <span className="font-normal text-ink-500"> · {t('editor.wallN', { n: rail.wallIndex + 1 })}</span>
              </p>
              <p className="mt-1 text-xs text-ink-700">
                {[t('editor.curtainRail.place', { length: Math.round(rail.length * 100), offset: Math.round(rail.offset * 100) }), ...curtains].join(' · ')}
              </p>
            </div>
            <p className="mt-1 text-xs text-ink-500">{t(overOpening ? 'editor.curtainRail.notOnCard' : 'editor.curtainRail.orphan')}</p>
            <CurtainRailRemove rail={rail} describedBy={`${id}-${rail.id}`} onRemoved={() => { removed.current = true; }} />
          </section>
        );
      })}
    </div>
  );
}
