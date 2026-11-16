import { Trash2 } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { designOf, effectiveRoom } from '@keyif/scene-engine';
import { Button } from '../../components/ui/Button';
import { Chip, ChipRow } from '../../components/ui/Chip';
import { cn } from '../../lib/cn';
import { useEditorStore } from '../editor.store';
import { DOOR_STYLES, OPENING_COLORS, resolveOpeningFinish, WINDOW_STYLES } from '../openings';
import { deleteDesignedOpening, railsOwnedBy } from './designWallOpeningActions';

/**
 * LV-8f-4 (slice 1): the designed wall openings of the "Kapı & pencere" list, after the scanned ones. A row has the "Tasarım" badge, the look (shape and
 * colour: `scene.openings` by the `dz:` id) and "Sil" (zone, look and the rails over it in one undo step; never gated by the availability predicate).
 * No size / swing / product fields, no curtain-rail controls (the store's rail actions read the room's own openings: a later slice), no move: "taşımak için
 * sil ve yeniden ekle". Nothing here writes the room.
 */
export function DesignedOpeningCards() {
  const { t } = useTranslation();
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  const readOnly = useEditorStore((s) => s.readOnly);
  const setOpeningFinish = useEditorStore((s) => s.setOpeningFinish);
  if (!room || !scene?.designZones?.length) return null;
  const eff = effectiveRoom(room, scene);
  const designed = designOf(eff).wallOpenings;
  if (!designed.length) return null;
  const count = { WINDOW: 0, DOOR: 0, OPENING: 0 };
  return (
    <>
      {designed.map((entry) => {
        const o = eff.openings.find((x) => x.id === entry.openingId);
        if (!o) return null;
        count[o.type] += 1;
        const finish = resolveOpeningFinish(scene, o);
        const styles = o.type === 'DOOR' ? DOOR_STYLES : WINDOW_STYLES;
        const styleNs = o.type === 'DOOR' ? 'editor.doorStyles' : 'editor.windowStyles';
        const rails = railsOwnedBy(o.id).length;
        return (
          <section key={o.id} data-testid="designed-opening-card" className="rounded-xl border border-ink-200 bg-ink-50 p-3">
            <div className="flex items-start justify-between gap-2">
              <p className="text-[13px] font-semibold">
                {t(`editor.openingTypes.${o.type}`)} {count[o.type]}
                <span className="font-normal text-ink-500"> · {t('editor.wallN', { n: o.wallIndex + 1 })}</span>
                <span data-testid="designed-opening-badge" className="ml-2 rounded-full bg-emerald-100 px-2 py-0.5 text-[11px] font-medium text-emerald-800">
                  {t('editor.designWallOpenings.badge')}
                </span>
              </p>
              <Button
                size="sm"
                variant="ghost"
                disabled={readOnly}
                aria-label={t('editor.designWallOpenings.remove')}
                data-testid="designed-opening-remove"
                onClick={() => deleteDesignedOpening(o.id)}
              >
                <Trash2 className="size-4" />
                <span className="ml-1">{rails > 0 ? t('editor.designWallOpenings.removeWithRails', { count: rails }) : t('editor.designWallOpenings.remove')}</span>
              </Button>
            </div>
            <p className="mt-1 text-xs text-ink-500">
              {t('editor.designWallOpenings.hint')} {Math.round(o.width * 100)} × {Math.round(o.height * 100)} cm
              {' '}· {t('editor.designWallOpenings.moveHint')}
            </p>
            <p className="mt-2 text-xs text-ink-500">{t('editor.shape')}</p>
            <ChipRow className="mt-1">
              {styles.map((s) => (
                <Chip key={s} active={finish.style === s} disabled={readOnly} onClick={() => setOpeningFinish(o.id, { style: s })}>
                  {t(`${styleNs}.${s}`)}
                </Chip>
              ))}
            </ChipRow>
            <p className="mt-2 text-xs text-ink-500">{t('editor.color')}</p>
            <div className="mt-1 flex flex-wrap gap-2">
              {OPENING_COLORS.map((c) => (
                <button
                  key={c.key}
                  type="button"
                  disabled={readOnly}
                  title={t(`editor.openingColors.${c.key}`)}
                  aria-label={t(`editor.openingColors.${c.key}`)}
                  aria-pressed={finish.colorKey === c.key}
                  onClick={() => setOpeningFinish(o.id, { color: c.key })}
                  className={cn(
                    'size-8 rounded-full border border-ink-950/10 ring-2 ring-offset-2 ring-offset-ink-50 transition-shadow',
                    finish.colorKey === c.key ? 'ring-emerald-500' : 'ring-transparent',
                  )}
                  style={{ backgroundColor: c.hex }}
                />
              ))}
            </div>
          </section>
        );
      })}
    </>
  );
}
