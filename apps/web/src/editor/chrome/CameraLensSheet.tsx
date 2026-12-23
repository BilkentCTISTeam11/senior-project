import { type KeyboardEvent, type MouseEvent, type ReactNode, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { Chip } from '../../components/ui/Chip';
import { cn } from '../../lib/cn';
import { applyLens, type LensChange, useCameraLens } from '../cameraLens';
import { useEditorStore } from '../editor.store';
import { Sheet } from '../sheets/Sheet';
import { LENS_FOCAL } from '../three/lensMath';

const rangeClass = 'mt-2 min-h-11 w-full accent-emerald-500 disabled:opacity-50';

/**
 * v1-7a: "Lens ayarları", the focal length, the camera height and the vertical correction of the 3D view. The rig owns the camera: every
 * control sends a change and shows the rig's readout. Sliders act at once; the correction switch and the reset fly.
 */
export function CameraLensSheet({ onClose }: { onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const ids = useId();
  const lens = useCameraLens((s) => s.readout);
  const mode = useEditorStore((s) => s.cameraMode);
  const canSave = useEditorStore((s) => s.savedCamerasEnabled);
  // The tilt a correction was refused at. The message goes with the next change, another tilt or another view (which has no readout).
  const [refusedAt, setRefusedAt] = useState<number | null>(null);
  if (refusedAt !== null && lens?.tiltDeg !== refusedAt) setRefusedAt(null);
  const send = (change: LensChange) => setRefusedAt(applyLens(change) === 'TOO_STEEP' ? (lens?.tiltDeg ?? null) : null);
  const goTo3d = (event: MouseEvent<HTMLElement>) => {
    // The button goes with the switch and the sliders wait for the flight: the sheet keeps the keyboard focus.
    const dialog = event.currentTarget.closest<HTMLElement>('[role="dialog"]');
    useEditorStore.getState().setCameraMode('ORBIT');
    dialog?.focus();
  };
  // The page's shortcuts leave every key of an input alone, so a focused slider closes the sheet here. Only that case: from anywhere else in
  // the sheet the page closes it, and a drag in the view keeps its Escape. Stopped, so no second handler acts on the same press.
  const closeFromSlider = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || !(event.target instanceof HTMLInputElement) || useEditorStore.getState().dragging) return;
    event.preventDefault();
    event.stopPropagation();
    onClose();
  };

  const body = (): ReactNode => {
    if (mode !== 'ORBIT')
      return (
        <>
          <p className="text-sm text-ink-700">{t('editor.lens.wrongView')}</p>
          <Button className="mt-3" variant="secondary" onClick={goTo3d}>
            {t('editor.lens.goTo3d')}
          </Button>
        </>
      );
    if (!lens) return null;
    const waiting = !lens.ready;
    const corrected = lens.shift !== null;
    const metres = lens.heightM.toLocaleString(i18n.language.startsWith('tr') ? 'tr-TR' : 'en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
    const height = t('editor.lens.heightValue', { m: metres });
    // Shown as up = positive; the stored sign is the frame's (positive = down).
    const up = Math.round(-(lens.shift ?? 0) * 100) || 0;
    const shift = t('editor.lens.shiftValue', { sign: up < 0 ? '-' : '', n: Math.abs(up) });
    return (
      <>
        <label className="block text-xs font-medium text-ink-700">
          {t('editor.lens.focal')} · {t('editor.lens.focalValue', { mm: lens.focalMm })}
          <input
            type="range"
            min={LENS_FOCAL.min}
            max={LENS_FOCAL.max}
            step={1}
            value={lens.focalMm}
            disabled={waiting}
            aria-label={t('editor.lens.focal')}
            aria-valuetext={t('editor.lens.focalValue', { mm: lens.focalMm })}
            aria-describedby={`${ids}-focal`}
            onChange={(event) => send({ kind: 'focal', mm: Number(event.currentTarget.value) })}
            className={rangeClass}
          />
        </label>
        <div className="mt-1 flex flex-wrap gap-2">
          {LENS_FOCAL.presets.map((mm) => (
            <Chip key={mm} className="h-11 md:h-9" active={lens.focalMm === mm} disabled={waiting} onClick={() => send({ kind: 'focal', mm })}>
              {t('editor.lens.focalValue', { mm })}
            </Chip>
          ))}
        </div>
        <p id={`${ids}-focal`} className="mt-2 text-xs text-ink-500">{t('editor.lens.focalHint')}</p>

        <label className="mt-4 block text-xs font-medium text-ink-700">
          {t('editor.lens.height')} · {height}
          {lens.aboveCeiling && <span className="font-normal"> ({t('editor.lens.aboveCeiling')})</span>}
          <input
            type="range"
            min={lens.minHeightM}
            max={lens.maxHeightM}
            step={0.05}
            value={lens.heightM}
            disabled={waiting}
            aria-label={t('editor.lens.height')}
            aria-valuetext={lens.aboveCeiling ? `${height}, ${t('editor.lens.aboveCeiling')}` : height}
            aria-describedby={lens.outside ? `${ids}-outside` : undefined}
            onChange={(event) => send({ kind: 'height', metres: Number(event.currentTarget.value) })}
            className={rangeClass}
          />
        </label>
        {lens.outside && <p id={`${ids}-outside`} className="mt-1 text-xs text-ink-600">{t('editor.lens.outside')}</p>}

        <div className="mt-4 flex items-center justify-between gap-3">
          <h3 className="text-sm font-medium text-ink-950">{t('editor.lens.correction')}</h3>
          {/* Not `disabled` while the camera flies: the switch that started the flight keeps the keyboard focus (the rig refuses a change). */}
          <button
            type="button"
            role="switch"
            aria-checked={corrected}
            aria-label={t('editor.lens.correction')}
            aria-describedby={`${ids}-correction`}
            aria-disabled={waiting || undefined}
            onClick={() => !waiting && send({ kind: 'correction', on: !corrected })}
            className={cn('min-h-11 min-w-11 rounded-full px-3 text-xs font-medium', corrected ? 'bg-emerald-500 text-white' : 'bg-ink-200 text-ink-600')}
          >
            {corrected ? t('editor.on') : t('editor.off')}
          </button>
        </div>
        <p id={`${ids}-correction`} className="mt-1 text-xs text-ink-500">{t('editor.lens.correctionHint')}</p>
        {refusedAt !== null && <p role="alert" className="mt-2 text-xs text-danger-600">{t('editor.lens.tooSteep')}</p>}
        {corrected && (
          <label className="mt-3 block text-xs font-medium text-ink-700">
            {t('editor.lens.shift')} · {shift}
            <input
              type="range"
              min={-100}
              max={100}
              step={1}
              value={up}
              disabled={waiting}
              aria-label={t('editor.lens.shift')}
              aria-valuetext={shift}
              onChange={(event) => send({ kind: 'shift', shift: -Number(event.currentTarget.value) / 100 || 0 })}
              className={rangeClass}
            />
          </label>
        )}

        <Button className="mt-4" variant="secondary" aria-disabled={waiting || undefined} onClick={() => !waiting && send({ kind: 'reset' })}>
          {t('editor.lens.reset')}
        </Button>
        {canSave && <p className="mt-3 text-xs text-ink-500">{t('editor.lens.saveHint')}</p>}
      </>
    );
  };

  return (
    <div className="contents" onKeyDown={closeFromSlider}>
      <Sheet title={t('editor.lens.title')} onClose={onClose} testId="camera-lens-sheet">
        {body()}
      </Sheet>
    </div>
  );
}
