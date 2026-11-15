import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { WALL_THICKNESS_RANGE, nicheMax, profileRoom, wallNames, wallShellFallsBack, wallThicknessOf, type ResolvedDesign } from '@keyif/scene-engine';
import type { RoomDocument } from '@keyif/scene-schema';
import { Button } from '../../components/ui/Button';
import { wallNameText } from '../areaEdit/wallLabelText';
import { useWallThicknessEdit } from './wallThickness.store';
import { useSetWallThickness } from './useWallThickness';
import { useWallProfileStore } from '../wallProfile.store';

const btn = 'min-h-11 min-w-11';
const MIN_CM = Math.round(WALL_THICKNESS_RANGE.min * 100);
const MAX_CM = Math.round(WALL_THICKNESS_RANGE.max * 100);
const DEFAULT_CM = MIN_CM;

/**
 * LV-8k (flag `VITE_WALL_THICKNESS`): "Duvar kalınlığı" of the picked wall, in cm (10 to 60). It edits the ROOM (`PATCH /rooms/:id` `wallThickness`), not the
 * design layer, and sits with the wall tools because a niche's depth limit follows it. "Varsayılan (10 cm)" clears the value; "Geri al" puts the last change
 * back in one step (the room is not in the scene history). Shown also: the niche limit of this wall, a notice when the open design has niches deeper than the
 * new cap (they are drawn at the cap, never deleted), and a notice when the room's thicknesses cannot be drawn (the shell then stays uniform).
 *
 * LV-8k-2: with the room's wall profile (the room inside its home) a wall shared with a neighbour shows the DERIVED body thickness read-only ("Komşu odayla ortak
 * duvar"); a typed value that is stored but inactive there is said so and can still be cleared; the niche limit is the profile's per-wall cap (0.08 there).
 * Without a profile (standalone room, public share, failed home fetch, unsaved outline edit) the field is exactly the 8k-1 field.
 */
export function WallThicknessField({ room, wallId, wallIndex, design }: { room: RoomDocument; wallId: string; wallIndex: number; design: ResolvedDesign | null }) {
  const { t } = useTranslation();
  const { set, pending } = useSetWallThickness();
  const last = useWallThicknessEdit((s) => s.last);
  const announce = useWallThicknessEdit((s) => s.announce);
  const profile = useWallProfileStore((s) => s.profile);
  const entry = profile?.walls[wallIndex];
  const sharedWall = Boolean(entry?.shared);
  const currentCm = Math.round(wallThicknessOf(room, wallIndex) * 100);
  const [text, setText] = useState(String(currentCm));
  const [shown, setShown] = useState(currentCm);
  const [error, setError] = useState<string | null>(null);
  if (shown !== currentCm) {
    setShown(currentCm);
    setText(String(currentCm));
  }
  const name = (() => {
    const entry = wallNames({ floorPolygon: room.floorPolygon, openings: room.openings, walls: room.walls })[wallIndex];
    return entry ? wallNameText(t, entry) : t('editor.design.wall.n', { n: wallIndex + 1 });
  })();
  const nicheCapCm = Math.round(nicheMax(room, wallIndex, profile) * 100);
  const derivedCm = Math.round((entry?.derived ?? 0) * 100);
  const tooDeep = design ? design.conflicts.filter((c) => c.code === 'WALL_ZONE_NICHE_TOO_DEEP').length : 0;
  const fallsBack = wallShellFallsBack(profileRoom(room, profile));

  const apply = async (thickness: number | null) => {
    setError(null);
    const done = await set(wallId, thickness);
    if (done.ok) {
      useWallThicknessEdit.getState().remember(wallId, done.previous);
      useWallThicknessEdit.getState().say(t('editor.wallThickness.saved'));
    } else {
      setError(done.message);
      setText(String(currentCm));
    }
  };
  const commit = () => {
    const cm = Number(text.replace(',', '.'));
    if (!Number.isFinite(cm)) return setText(String(currentCm));
    const rounded = Math.round(cm);
    if (rounded < MIN_CM || rounded > MAX_CM) {
      setText(String(currentCm));
      return setError(t('editor.wallThickness.range', { min: MIN_CM, max: MAX_CM }));
    }
    if (rounded === currentCm) return setError(null);
    void apply(rounded === DEFAULT_CM ? null : rounded / 100);
  };
  const stored = currentCm !== DEFAULT_CM; // a typed value is stored (active, or inactive on a shared wall)
  const undo = !sharedWall && last && last.wallId === wallId ? last : null;

  return (
    <section data-testid="wall-thickness" aria-label={t('editor.wallThickness.title')} className="space-y-2 border-t border-ink-100 pt-4">
      <h3 className="text-sm font-medium">{t('editor.wallThickness.title')}</h3>
      <div className="flex flex-wrap items-end gap-3">
        <label className="text-xs text-ink-600">
          {sharedWall ? t('editor.wallThickness.sharedField') : t('editor.wallThickness.field', { min: MIN_CM, max: MAX_CM })}
          <input
            type="number"
            inputMode="decimal"
            min={MIN_CM}
            max={MAX_CM}
            step={1}
            value={sharedWall ? derivedCm : text}
            disabled={pending || sharedWall}
            readOnly={sharedWall}
            data-testid="wall-thickness-input"
            onChange={(e) => setText(e.target.value)}
            onBlur={commit}
            onKeyDown={(e) => e.key === 'Enter' && commit()}
            className="mt-1 h-11 w-28 rounded-lg border border-ink-200 bg-white px-3 text-sm text-ink-900"
          />
        </label>
        <Button type="button" size="sm" className={btn} variant="secondary" disabled={pending || !stored} data-testid="wall-thickness-default" onClick={() => void apply(null)}>
          {t('editor.wallThickness.default', { cm: DEFAULT_CM })}
        </Button>
        <Button type="button" size="sm" className={btn} variant="secondary" disabled={pending || !undo} data-testid="wall-thickness-undo" onClick={() => undo && void apply(undo.previous).then(() => useWallThicknessEdit.getState().forget())}>
          {t('editor.wallThickness.undo')}
        </Button>
      </div>
      {sharedWall ? (
        <>
          <p className="text-xs text-ink-600" data-testid="wall-thickness-shared">
            {t('editor.wallThickness.shared', { name, cm: derivedCm })}
          </p>
          {entry?.inactiveTyped && (
            <p className="text-xs text-ink-600" data-testid="wall-thickness-inactive">
              {t('editor.wallThickness.inactive', { cm: currentCm })}
            </p>
          )}
        </>
      ) : (
        <p className="text-xs text-ink-600" data-testid="wall-thickness-hint">
          {t('editor.wallThickness.hint', { name })}
        </p>
      )}
      <p className="text-xs text-ink-600" data-testid="wall-thickness-niche">
        {t(sharedWall ? 'editor.wallThickness.nicheLimitShared' : 'editor.wallThickness.nicheLimit', { cm: nicheCapCm })}
      </p>

      {tooDeep > 0 && (
        <p role="status" data-testid="wall-thickness-niche-notice" className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800">
          {t('editor.wallThickness.nicheNotice', { count: tooDeep })}
        </p>
      )}
      {fallsBack && (
        <p role="status" data-testid="wall-thickness-uniform" className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800">
          {t('editor.wallThickness.uniform', { cm: DEFAULT_CM })}
        </p>
      )}
      {error && (
        <p role="alert" data-testid="wall-thickness-error" className="rounded-xl bg-danger-50 px-3 py-2 text-xs text-danger-600">
          {error}
        </p>
      )}
      <p role="status" aria-live="polite" className="sr-only" data-testid="wall-thickness-announce">
        {announce}
      </p>
    </section>
  );
}
