import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type CurtainRail, type RoomDocument, type SceneDocument } from '@keyif/scene-schema';
import { effectiveRoom, railMount, railOverOpening } from '@keyif/scene-engine';
import { Button } from '../../components/ui/Button';
import { curtainsOnRail, useEditorStore } from '../editor.store';

/** Removes a rail (57-D). One that carries curtains asks first, because the curtains go with it. */
export function CurtainRailRemove({ rail }: { rail: CurtainRail }) {
  const { t } = useTranslation();
  const removeCurtainRail = useEditorStore((s) => s.removeCurtainRail);
  const hanging = useEditorStore((s) => (s.scene && s.room ? curtainsOnRail(s.scene, s.room, s.products, rail.id).length : 0));
  const [confirming, setConfirming] = useState(false);
  const kind = railMount(rail) === 'CEILING' ? 'Ceiling' : 'Wall';
  return (
    <>
      {confirming && hanging > 0 ? (
        <div
          className="mt-2 flex flex-wrap items-center gap-2"
          role="group"
          aria-label={t(`editor.curtainRail.remove${kind}`)}
        >
          <span className="min-w-0 basis-full text-sm text-ink-700 sm:basis-auto">
            {t('editor.curtainRail.confirmRemove', { count: hanging })}
          </span>
          {/* The two actions stay on one line, even at phone width. */}
          <div
            className="flex shrink-0 flex-nowrap items-center gap-2"
            data-testid="curtain-rail-confirm-actions"
          >
            <Button
              size="sm"
              variant="danger"
              onClick={() => {
                removeCurtainRail(rail.id);
                setConfirming(false);
              }}
            >
              {t('editor.curtainRail.confirm')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setConfirming(false)}>
              {t('common.cancel')}
            </Button>
          </div>
        </div>
      ) : (
        <Button
          size="sm"
          variant="ghost"
          className="mt-2"
          onClick={() => (hanging > 0 ? setConfirming(true) : removeCurtainRail(rail.id))}
        >
          {t(`editor.curtainRail.remove${kind}`)}
        </Button>
      )}
    </>
  );
}

/**
 * The rails that no opening card shows: a rail stays when its window is deleted (CV2-16d0), and this is where it can be removed (GENEL-19).
 * A rail over a designed opening is not one of them: it goes with that opening.
 */
export function orphanRails(room: RoomDocument, scene: SceneDocument): CurtainRail[] {
  const rails = scene.curtainRails ?? [];
  if (rails.length === 0) return [];
  const own = new Set(room.openings.map((o) => o.id));
  const effective = effectiveRoom(room, scene).openings;
  const shown = new Set([
    ...room.openings.map((o) => railOverOpening(rails, o, room.openings)?.id),
    ...effective.filter((o) => !own.has(o.id)).map((o) => railOverOpening(rails, o, effective)?.id),
  ]);
  return rails.filter((r) => !shown.has(r.id));
}

export function OrphanRailCards() {
  const { t } = useTranslation();
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  if (!room || !scene) return null;
  return orphanRails(room, scene).map((rail) => (
    <section key={rail.id} data-testid="orphan-rail-card" className="rounded-xl border border-ink-200 bg-ink-50 p-3">
      <p className="text-[13px] font-semibold">
        {t(railMount(rail) === 'CEILING' ? 'editor.curtainRail.mountCeiling' : 'editor.curtainRail.mountWall')}
        <span className="font-normal text-ink-500"> · {t('editor.wallN', { n: rail.wallIndex + 1 })}</span>
      </p>
      <p className="mt-1 text-xs text-ink-500">{t('editor.curtainRail.orphan')}</p>
      <CurtainRailRemove rail={rail} />
    </section>
  ));
}
