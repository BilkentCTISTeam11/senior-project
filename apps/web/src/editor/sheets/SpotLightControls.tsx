import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import { lightSpecOf } from '@keyif/scene-engine';
import { type FixtureLight, type PlacedItem, type RoomDocument } from '@keyif/scene-schema';
import { cn } from '../../lib/cn';
import { beamLabelKey, displayBeam, offeredOptics, washAvailable } from '../lightOptics';

const chip = (active: boolean) =>
  cn('min-h-11 rounded-full px-3 text-xs ring-1', active ? 'bg-amber-100 ring-amber-500' : 'bg-white ring-ink-200');

/**
 * CV2-20 20d (spec 8): the beam and optic choices of one spot in the Lighting sheet, only for a product with a light spec and only for what
 * that product accepts (OVAL / WASH only once the render can draw them, `renderCapabilities`). Not shown in the product list (owner rule 1).
 * Optics are a visual choice: no price, no SKU. The wall-washer is offered but disabled, with a hint, when the spot is not within reach of a wall.
 */
export function SpotLightControls({
  item,
  light,
  name,
  room,
  onChange,
}: {
  item: PlacedItem;
  light: FixtureLight | undefined;
  name: string;
  room: RoomDocument | null;
  onChange: (patch: { beam?: number | null; optic?: FixtureLight['optic'] | 'CLEAR' | null }) => void;
}) {
  const { t } = useTranslation();
  const hintId = useId();
  const spec = lightSpecOf(item.productId);
  if (!spec) return null;
  const beam = displayBeam(light);
  const optics = offeredOptics(item.productId, spec);
  const washOk = washAvailable(room, item);
  return (
    <>
      {spec.beamOptions.length > 1 && (
        <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label={t('editor.beamAngleFor', { name })}>
          {spec.beamOptions.map((deg) => (
            <button
              key={deg}
              type="button"
              aria-pressed={beam === deg}
              onClick={() => onChange({ beam: deg })}
              className={chip(beam === deg)}
            >
              {t(beamLabelKey(deg), { deg })}
            </button>
          ))}
        </div>
      )}
      {optics.length > 0 && (
        <>
          <div className="mt-2 flex flex-wrap gap-1.5" role="group" aria-label={t('editor.opticLabel')}>
            <button type="button" aria-pressed={light?.optic === undefined} onClick={() => onChange({ optic: null })} className={chip(light?.optic === undefined)}>
              {t('editor.optic.none')}
            </button>
            {optics.map((optic) => {
              const blocked = optic === 'WASH' && !washOk;
              return (
                <button
                  key={optic}
                  type="button"
                  aria-pressed={light?.optic === optic}
                  aria-disabled={blocked || undefined}
                  aria-describedby={blocked ? hintId : undefined}
                  onClick={() => !blocked && onChange({ optic })}
                  className={cn(chip(light?.optic === optic), blocked && 'cursor-not-allowed opacity-50')}
                >
                  {t(`editor.optic.${optic}`)}
                </button>
              );
            })}
          </div>
          {optics.includes('WASH') && !washOk && (
            <p id={hintId} className="mt-1 text-xs text-ink-500">
              {t('editor.opticWashFar')}
            </p>
          )}
        </>
      )}
    </>
  );
}
