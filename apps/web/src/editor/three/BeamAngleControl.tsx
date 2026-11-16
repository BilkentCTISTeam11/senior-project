import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { lightSpecOf } from '@keyif/scene-engine';
import { type PlacedItem, type SceneDocument } from '@keyif/scene-schema';
import { useEditorStore } from '../editor.store';
import { beamLabelKey, displayBeam } from '../lightOptics';

const FIELD = 'flex h-8 items-center rounded-md border border-ink-200 px-2 text-ink-700';

/**
 * CV2-20 20d (spec 8, 14.8, 14.16.8): the spot's beam in the selection toolbar, replacing the old cone-angle field. It shows the FULL
 * angle (an item stored at a half-angle of 50 shows 100; display only, nothing is written before an edit) and writes `beam`, which wins over
 * and removes the legacy half-angle. A product with a light spec offers only its own beams (a compact list; the Lighting sheet has the chips);
 * a product without one keeps the numeric field, 10..150.
 */
export function BeamAngleControl({ item, scene }: { item: PlacedItem; scene: SceneDocument | null }) {
  const { t } = useTranslation();
  const setFixtureLight = useEditorStore((s) => s.setFixtureLight);
  const entry = scene?.lighting.fixtures?.find((f) => f.itemId === item.id);
  const shown = displayBeam(entry);
  const spec = lightSpecOf(item.productId);
  if (spec) {
    const options = spec.beamOptions.includes(shown) ? spec.beamOptions : [...spec.beamOptions, shown].sort((a, b) => a - b);
    return (
      <div className={FIELD}>
        <select
          aria-label={t('editor.beamAngle')}
          title={t('editor.beamAngle')}
          value={String(shown)}
          onChange={(event) => setFixtureLight(item.id, { beam: Number(event.target.value) })}
          onKeyDown={(event) => event.stopPropagation()}
          className="bg-transparent text-xs tabular-nums outline-none"
        >
          {options.map((deg) => (
            <option key={deg} value={String(deg)}>
              {t(beamLabelKey(deg), { deg })}
            </option>
          ))}
        </select>
      </div>
    );
  }
  return <BeamNumberField item={item} shown={shown} />;
}

function BeamNumberField({ item, shown }: { item: PlacedItem; shown: number }) {
  const { t } = useTranslation();
  const setFixtureLight = useEditorStore((s) => s.setFixtureLight);
  const [draft, setDraft] = useState(() => String(shown));
  const input = useRef<HTMLInputElement>(null);
  const edited = useRef(false);

  useEffect(() => {
    if (document.activeElement !== input.current) setDraft(String(shown));
  }, [shown]);

  const commit = () => {
    if (!edited.current) {
      setDraft(String(shown));
      return;
    }
    edited.current = false;
    const raw = draft.trim();
    const degrees = raw ? Number(raw.replace(',', '.')) : NaN;
    if (Number.isFinite(degrees)) setFixtureLight(item.id, { beam: degrees });
    setDraft(String(shown));
  };

  return (
    <div className={FIELD}>
      <input
        ref={input}
        type="number"
        inputMode="decimal"
        step="any"
        min={10}
        max={150}
        aria-label={t('editor.beamAngle')}
        title={t('editor.beamAngle')}
        value={draft}
        onChange={(event) => {
          edited.current = true;
          setDraft(event.target.value);
        }}
        onBlur={commit}
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Enter') {
            event.preventDefault();
            event.currentTarget.blur();
          } else if (event.key === 'Escape') {
            edited.current = false;
            setDraft(String(shown));
            event.currentTarget.blur();
          }
        }}
        className="w-11 bg-transparent text-right text-xs tabular-nums outline-none [appearance:textfield] [&::-webkit-inner-spin-button]:appearance-none [&::-webkit-outer-spin-button]:appearance-none"
      />
      <span aria-hidden="true" className="text-xs">
        °
      </span>
    </div>
  );
}
