import { memo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { getCaptureKeyDef, toCaptureKey, type CapturedObject } from '@keyif/scene-schema';
import { useEditorStore } from './editor.store';
import { selectEffectiveCapturedObjects, selectHiddenCapturedObjects } from './capturedSelectors';
import { focusEditorMenu } from './capturedAccessibility';
import { isTouchFirst } from '../lib/device';
import { capturedColorName } from './capturedColors';
import { capturedLabel, capturedPermissions } from './capturedEdits';
import { FloatingSelectionToolbar } from './FloatingSelectionToolbar';
import { CapturedRetypeSheet } from './CapturedRetypeSheet';

export const CAPTURED_SWATCHES = [
  '#f4f1ea',
  '#ffffff',
  '#d6d2c9',
  '#aaa49b',
  '#78736b',
  '#494641',
  '#242424',
  '#e0c49a',
  '#bb9367',
  '#91613f',
  '#68462f',
] as const;
export const CapturedObjectToolbar = memo(function CapturedObjectToolbar() {
  const objects = useEditorStore(selectEffectiveCapturedObjects);
  const selectedId = useEditorStore((s) => s.selectedCapturedId);
  const sheet = useEditorStore((s) => s.sheet);
  const wallPick = useEditorStore((s) => s.wallPick || s.placementPick !== null);
  const mode = useEditorStore((s) => s.cameraMode);
  const object = objects.find((o) => o.id === selectedId && o.visible);
  return object && !sheet && !wallPick && mode !== 'WALKTHROUGH' && mode !== 'FLOOR_PLAN' ? (
    <Toolbar key={object.id} object={object} />
  ) : null;
});

const buttonClass =
  'min-h-11 min-w-11 rounded-md px-2 text-sm text-ink-700 hover:bg-ink-100 focus-visible:outline focus-visible:outline-2 focus-visible:outline-emerald-600';
const Toolbar = memo(function Toolbar({ object }: { object: CapturedObject }) {
  const { t, i18n } = useTranslation();
  const scannedColor = useEditorStore(
    (s) => s.room?.capturedObjects.find((o) => o.id === object.id)?.colorHex ?? '#808080',
  );
  const hideCaptured = useEditorStore((s) => s.hideCaptured);
  const colorCaptured = useEditorStore((s) => s.colorCaptured);
  const rotateCaptured = useEditorStore((s) => s.rotateCaptured);
  const nudgeCaptured = useEditorStore((s) => s.nudgeCaptured);
  const startReplaceCaptured = useEditorStore((s) => s.startReplaceCaptured);
  const resetCaptured = useEditorStore((s) => s.resetCaptured);
  const [retyping, setRetyping] = useState(false);
  const typeTrigger = useRef<HTMLButtonElement>(null);
  const role = getCaptureKeyDef(toCaptureKey(object.category, undefined, object.rawCategory))?.role;
  const canRetype = role !== 'opening' && role !== 'surface';
  const [touch] = useState(isTouchFirst);
  const palette = useRef<HTMLDetailsElement>(null);
  const paletteTrigger = useRef<HTMLElement>(null);
  const permissions = capturedPermissions(object);
  const label = capturedLabel(object, i18n.language);
  return (
    <>
      <FloatingSelectionToolbar label={t('editor.scanToolbar')}>
        <span className="px-2 text-sm font-semibold">
          {label}{' '}
          <span className="rounded bg-ink-100 px-1 text-xs font-normal">{t('editor.scanned')}</span>
        </span>
        {canRetype && (
          <button
            ref={typeTrigger}
            className={buttonClass}
            disabled={retyping}
            onClick={() => setRetyping(true)}
          >
            {t('editor.retype.changeType')}
          </button>
        )}
        <button
          className={buttonClass}
          onClick={() => {
            hideCaptured(object.id, true);
            focusEditorMenu();
          }}
        >
          {t('editor.hideCaptured')}
        </button>
        <details
          ref={palette}
          className="relative"
          onKeyDown={(e) => {
            if (e.key === 'Escape' && palette.current?.open) {
              e.preventDefault();
              e.stopPropagation();
              palette.current.open = false;
              paletteTrigger.current?.focus();
            }
          }}
        >
          <summary
            ref={paletteTrigger}
            className={`${buttonClass} flex cursor-pointer items-center`}
          >
            {t('editor.capturedColour')}
          </summary>
          <fieldset className="flex max-w-64 flex-wrap items-center gap-1 rounded border border-ink-200 bg-white p-1 shadow-md">
            <legend className="px-1 text-xs">{t('editor.capturedColour')}</legend>
            {[...new Set([scannedColor, ...CAPTURED_SWATCHES])].map((hex) => (
              <button
                key={hex}
                aria-label={t('editor.capturedSwatch', {
                  name: t(`editor.capturedColours.${capturedColorName(hex)}`),
                })}
                aria-pressed={(object.colorHex ?? '#808080') === hex}
                className={`flex size-11 items-center justify-center rounded hover:bg-ink-100 ${(object.colorHex ?? '#808080') === hex ? 'ring-2 ring-emerald-700' : ''}`}
                onClick={() => colorCaptured(object.id, hex)}
              >
                <span
                  className="size-6 rounded-full border-2 border-ink-500"
                  style={{ backgroundColor: hex }}
                />
              </button>
            ))}
            <button className={buttonClass} onClick={() => colorCaptured(object.id)}>
              {t('editor.scannedColour')}
            </button>
          </fieldset>
        </details>
        {permissions.move && (
          <>
            <button
              className={buttonClass}
              aria-label={t('editor.rotateLeft')}
              onClick={() => rotateCaptured(object.id, -Math.PI / 12)}
            >
              {t('editor.capturedRotationDegrees', { degrees: '−15' })}
            </button>
            <button
              className={buttonClass}
              aria-label={t('editor.rotateRight')}
              onClick={() => rotateCaptured(object.id, Math.PI / 12)}
            >
              {t('editor.capturedRotationDegrees', { degrees: '+15' })}
            </button>
            <Rotation object={object} />
            {(
              [
                ['xMinus', -1, 0],
                ['xPlus', 1, 0],
                ['zMinus', 0, -1],
                ['zPlus', 0, 1],
              ] as const
            ).map(([key, x, z]) => (
              <button
                key={key}
                className={buttonClass}
                title={touch ? undefined : t('editor.capturedNudgeHint')}
                onClick={(e) =>
                  nudgeCaptured(
                    object.id,
                    x * (e.shiftKey ? 0.01 : 0.05),
                    z * (e.shiftKey ? 0.01 : 0.05),
                  )
                }
              >
                {t(`editor.nudge.${key}`)}
              </button>
            ))}
          </>
        )}
        {permissions.replace && (
          <button className={buttonClass} onClick={() => startReplaceCaptured(object.id)}>
            {t('editor.replaceCaptured')}
          </button>
        )}
        <button className={buttonClass} onClick={() => resetCaptured(object.id)}>
          {t('editor.resetCaptured')}
        </button>
      </FloatingSelectionToolbar>
      {retyping && (
        <CapturedRetypeSheet
          object={object}
          onClose={() => setRetyping(false)}
          trigger={typeTrigger}
        />
      )}
    </>
  );
});

function Rotation({ object }: { object: CapturedObject }) {
  const { t } = useTranslation();
  const [draft, setDraft] = useState<string | null>(null);
  const edited = useRef(false);
  const degrees = Math.round(((((object.rotationY * 180) / Math.PI) % 360) + 360) % 360);
  const commit = () => {
    if (edited.current && draft?.trim() && Number.isFinite(Number(draft)))
      useEditorStore.getState().setCapturedRotation(object.id, (Number(draft) * Math.PI) / 180);
    edited.current = false;
    setDraft(null);
  };
  return (
    <label className="flex h-11 items-center gap-1 text-sm">
      <span className="sr-only">{t('editor.rotationAngle')}</span>
      <input
        type="number"
        inputMode="decimal"
        className="h-11 w-16 rounded border border-ink-200 px-1"
        value={draft ?? degrees}
        onChange={(e) => {
          edited.current = true;
          setDraft(e.target.value);
        }}
        onBlur={commit}
        onKeyDown={(e) => {
          e.stopPropagation();
          if (e.key === 'Enter') e.currentTarget.blur();
          if (e.key === 'Escape') {
            edited.current = false;
            setDraft(null);
            e.currentTarget.blur();
          }
        }}
      />
      °
    </label>
  );
}

/** Raw room order; only design-hidden objects belong to this restore list. */
export const HiddenCapturedList = memo(function HiddenCapturedList() {
  const { t, i18n } = useTranslation();
  const hidden = useEditorStore(selectHiddenCapturedObjects);
  const hideCaptured = useEditorStore((s) => s.hideCaptured);
  if (!hidden.length) return null;
  return (
    <details className="px-3 py-2">
      <summary className="flex min-h-11 cursor-pointer items-center text-sm">
        {t('editor.hiddenCaptured', { count: hidden.length })}
      </summary>
      <ul className="max-h-60 overflow-y-auto">
        {hidden.map((object) => (
          <li key={object.id} className="flex items-center justify-between gap-2 text-sm">
            {capturedLabel(object, i18n.language)}{' '}
            <button className={buttonClass} onClick={() => hideCaptured(object.id, false)}>
              {t('editor.showCaptured')}
            </button>
          </li>
        ))}
      </ul>
    </details>
  );
});
