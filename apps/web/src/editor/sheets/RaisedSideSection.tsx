import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { Vec2 } from '@keyif/scene-schema';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { CeilingStepPicker, StepGoneAlert } from './CeilingStepPicker';
import {
  defaultRaisedSideDraft,
  defaultRectDraft,
  type RaisedDraft,
  type RaisedState,
} from './raisedSideDraft';

const PREFIX = 'editor.raisedSide';
const RECT_KEYS = ['x', 'z', 'width', 'depth', 'elevation'] as const;

/**
 * LV-4m-3: the whole "Yükseltilmiş zemin" section: add/remove, the choice between a rectangle and a raised side, the
 * rectangle's fields, the line picker for the side, the one-area notice, the gone alert and the note about openings below
 * the raised floor. Kept out of DimensionsTab, which only derives the state and holds the draft.
 */
export function RaisedSideSection({
  draft,
  onChange,
  floorPolygon,
  replacesRect,
  state,
  liftDoors,
  onLiftDoors,
}: {
  draft: RaisedDraft | null;
  /** Every change of the draft (`null`: no raised area); the parent also drops stale server issues. */
  onChange: (draft: RaisedDraft | null) => void;
  floorPolygon: Vec2[];
  /** The room stores a rectangle that a raised side would replace. */
  replacesRect: boolean;
  state: RaisedState;
  liftDoors: boolean;
  onLiftDoors: (lift: boolean) => void;
}) {
  const { t } = useTranslation();
  const modeName = useId();
  // Moving the line (and entering the side mode) puts focus in the picker every time: a new key remounts it.
  const [focusTick, setFocusTick] = useState(0);
  const mode = draft?.mode ?? null;
  const elevationOf = () => (draft?.mode === 'rect' ? draft.area.elevation : draft?.mode === 'side' ? draft.step.elevation : '15');

  const switchMode = (next: 'rect' | 'side') => {
    if (!draft || draft.mode === next) return;
    if (next === 'side') {
      setFocusTick((n) => n + 1);
      onChange({ mode: 'side', step: defaultRaisedSideDraft(elevationOf()), rect: draft.mode === 'rect' ? draft.area : undefined });
    } else {
      onChange({ mode: 'rect', area: draft.mode === 'side' && draft.rect ? draft.rect : defaultRectDraft(floorPolygon, elevationOf()) });
    }
  };

  const { parsed, gone, noFit } = state;
  const sideStep = draft?.mode === 'side' ? draft.step : null;
  // Interior-wall (structure) openings are out of scope: the note and the action only cover outer-wall doors and windows.
  const doorCount = state.doorsBelow.length;

  return (
    <section className="min-w-0 space-y-3 border-t border-ink-200 pt-4" aria-label={t('editor.raisedArea.title')}>
      <div className="flex items-center justify-between gap-2">
        <h3 className="text-sm font-semibold text-ink-900">{t('editor.raisedArea.title')}</h3>
        <Button type="button" size="sm" onClick={() => onChange(draft ? null : { mode: 'rect', area: defaultRectDraft(floorPolygon) })}>
          {t(draft ? 'editor.raisedArea.remove' : 'editor.raisedArea.add')}
        </Button>
      </div>
      {mode && (
        <fieldset className="min-w-0 space-y-1.5">
          <legend className="text-sm font-medium text-ink-700">{t(`${PREFIX}.mode`)}</legend>
          <div className="flex min-w-0 flex-wrap gap-2">
            {(['rect', 'side'] as const).map((m) => (
              <label
                key={m}
                className={`flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border px-3 py-1 text-sm focus-within:outline-2 focus-within:outline-emerald-500 ${mode === m ? 'border-emerald-500 bg-emerald-500/10' : 'border-ink-200 bg-white'}`}
              >
                <input
                  type="radio"
                  name={modeName}
                  data-testid={`raised-mode-${m}`}
                  checked={mode === m}
                  onChange={() => switchMode(m)}
                />
                {t(`${PREFIX}.${m === 'rect' ? 'modeRect' : 'modeSide'}`)}
              </label>
            ))}
          </div>
        </fieldset>
      )}
      {draft?.mode === 'side' && replacesRect && <Alert tone="info">{t(`${PREFIX}.replacesRect`)}</Alert>}
      {draft?.mode === 'rect' && (
        <div className="grid min-w-0 grid-cols-2 gap-3">
          {RECT_KEYS.map((key) => (
            <Field
              key={key}
              className="min-w-0"
              label={t(`editor.raisedArea.${key}`)}
              type="number"
              inputMode="decimal"
              step="1"
              min={key === 'elevation' ? '2' : key === 'width' || key === 'depth' ? '1' : '0'}
              value={draft.area[key]}
              onChange={(e) => onChange({ mode: 'rect', area: { ...draft.area, [key]: e.target.value } })}
            />
          ))}
        </div>
      )}
      {draft?.mode === 'side' && sideStep && (
        <CeilingStepPicker
          key={focusTick}
          floorPolygon={floorPolygon}
          draft={sideStep}
          autoFocus={focusTick > 0}
          showFitError={false}
          i18nPrefix={PREFIX}
          showSlopeHint={false}
          onChange={(step) => onChange({ ...draft, step })}
        />
      )}
      {draft?.mode === 'side' && sideStep && gone && (
        <StepGoneAlert
          i18nPrefix={PREFIX}
          goneKey="gone"
          onMove={() => {
            // Move: keep the height, draw the line again (as a new line, so it is not "the saved one").
            setFocusTick((n) => n + 1);
            onChange({ ...draft, stored: undefined, step: { ...sideStep, id: crypto.randomUUID(), a: null, b: null } });
          }}
          onRemove={() => onChange(null)}
        />
      )}
      {draft && !parsed && !gone && !noFit && (draft.mode === 'rect' || (draft.step.a && draft.step.b && draft.step.side)) && (
        <Alert tone="danger">{t('editor.raisedArea.invalidNumbers')}</Alert>
      )}
      {state.issues.map((issue, index) => (
        <Alert key={`${issue.code}-${index}`} tone="danger">
          {t(`editor.raisedArea.errors.${issue.code}`, { defaultValue: t('common.error') })}
        </Alert>
      ))}
      {doorCount > 0 && (
        <div className="space-y-2" data-testid="raised-doors-note">
          <Alert tone="info">{t(liftDoors ? `${PREFIX}.doorsPending` : `${PREFIX}.doorsNote`, { count: doorCount })}</Alert>
          <Button type="button" size="sm" variant="secondary" onClick={() => onLiftDoors(!liftDoors)}>
            {t(liftDoors ? `${PREFIX}.doorsCancel` : `${PREFIX}.doorsAction`)}
          </Button>
        </div>
      )}
    </section>
  );
}
