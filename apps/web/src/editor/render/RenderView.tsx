import { Loader2, X } from 'lucide-react';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { useEditorStore } from '../editor.store';
import { deliverImage } from '../share/image';
import { EV_RANGE, WB_RANGE } from './exposure';
import type { RenderCapability, RenderCapabilityReason } from './gpuCapability';
import { defaultCapability, defaultRenderDeps } from './renderDefaults';
import { renderNotes, type RenderNote } from './renderNotes';
import { type PrepareRefusal, type Prepared, type PrepareResult, prepareRender } from './renderPrepare';
import {
  RENDER_LONG_SIDE,
  type RenderHandle,
  type RenderOutcome,
  type RenderProgress,
  type RenderSizeChoice,
  startRender,
} from './renderSession';

/**
 * LV-8i-1d: the full-screen render view. Flow: device check -> camera guard -> session. While the session runs the picture fills in as it
 * converges; Durdur ends the accumulation early (the picture so far is denoised and kept); then Kaydet / Paylaş (the editor's share-image
 * path), the Parlaklık slider (an EV offset on the stored HDR image: no re-render), the size choice (restarts the render), Kapat.
 *
 * The services are injectable so the view is tested without a GPU or a live canvas; `defaultServices` wire the real ones.
 */
export interface RenderServices {
  capability(): Promise<RenderCapability>;
  prepare(longSide: number): PrepareResult;
  start(prepared: Prepared, onProgress: (progress: RenderProgress) => void): RenderHandle;
  deliver(blob: Blob, title: string, mode: 'save' | 'share'): Promise<void>;
}

export const defaultServices: RenderServices = {
  capability: defaultCapability,
  prepare: prepareRender,
  start: (prepared, onProgress) =>
    startRender(
      { scene: prepared.scene, camera: prepared.camera, width: prepared.width, height: prepared.height, onProgress, release: prepared.release, illuminant: prepared.report.illuminantRgb },
      defaultRenderDeps(prepared.frameLoop),
    ),
  deliver: (blob, title, mode) => deliverImage(blob, title, mode === 'save' ? { download: true } : {}),
};

type Stage = { kind: 'checking' } | { kind: 'error' } | { kind: 'unsupported'; reason: RenderCapabilityReason } | { kind: 'refused'; reason: PrepareRefusal } | { kind: 'session' };

/** A value that changes at most once per `ms` (the screen-reader announcement of the progress). */
function useThrottled<T>(value: T, ms: number): T {
  const [shown, setShown] = useState(value);
  const last = useRef(0);
  useEffect(() => {
    const wait = Math.max(0, last.current + ms - Date.now());
    const id = window.setTimeout(() => {
      last.current = Date.now();
      setShown(value);
    }, wait);
    return () => window.clearTimeout(id);
  }, [value, ms]);
  return shown;
}
/** At most one progress announcement per this many ms. */
export const ANNOUNCE_MS = 5000;

const FOCUSABLE = 'button:not(:disabled), input:not(:disabled), [tabindex="0"]';

/** A placed item's product name for the notes; falls back to the object's own name. */
function itemName(itemId: string | undefined, fallback: string): string {
  const state = useEditorStore.getState();
  const item = itemId ? (state.aiPreview ?? state.scene)?.items.find((candidate) => candidate.id === itemId) : undefined;
  return (item && state.products[item.productId]?.name) || fallback;
}

export function RenderView({ onClose, services = defaultServices }: { onClose: () => void; services?: RenderServices }) {
  const { t } = useTranslation();
  const designName = useEditorStore((s) => s.name);
  const dialog = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const handle = useRef<RenderHandle | null>(null);
  const generation = useRef(0);
  const [stage, setStage] = useState<Stage>({ kind: 'checking' });
  const [progress, setProgress] = useState<RenderProgress | null>(null);
  const [outcome, setOutcome] = useState<RenderOutcome | null>(null);
  const [notes, setNotes] = useState<RenderNote[]>([]);
  const [ev, setEv] = useState(0);
  /** The Renk slider: -1 Sıcak .. +1 Soğuk around the automatic white balance (0). */
  const [colour, setColour] = useState(0);
  const [size, setSize] = useState<RenderSizeChoice>('standard');
  const [busy, setBusy] = useState<'save' | 'share' | null>(null);
  const [error, setError] = useState('');
  const [stopping, setStopping] = useState(false);

  /** Back to "checking" with nothing from the previous run (restart, retry, another size). */
  const clearRun = () => {
    setOutcome(null);
    setProgress(null);
    setNotes([]);
    setError('');
    setStage({ kind: 'checking' });
  };

  const begin = useCallback(
    async (choice: RenderSizeChoice) => {
      const run = ++generation.current;
      const stale = () => generation.current !== run;
      try {
        const capability = await services.capability();
        if (stale()) return;
        if (!capability.ok) {
          setStage({ kind: 'unsupported', reason: capability.reason });
          return;
        }
        const prepared = services.prepare(RENDER_LONG_SIDE[choice]);
        if (!prepared.ok) {
          setStage({ kind: 'refused', reason: prepared.reason });
          return;
        }
        let started: RenderHandle;
        try {
          started = services.start(prepared, (next) => {
            if (generation.current === run) setProgress(next);
          });
        } catch (error) {
          prepared.release();
          throw error;
        }
        setNotes(renderNotes(prepared.report, itemName));
        setStage({ kind: 'session' });
        handle.current = started;
        void started.done.then((result) => {
          if (generation.current === run) setOutcome(result);
        });
      } catch {
        // A hand-over or start that throws is a plain, closable failure, never a spinner that stays.
        if (!stale()) setStage({ kind: 'error' });
      }
    },
    [services],
  );

  useEffect(() => {
    // The session is an external system: starting it sets state only from its callbacks (after the first await).
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void begin('standard');
    return () => {
      // The counter and the handle are plain refs on purpose: the cleanup must see the latest values, not the ones from the mount.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      generation.current++;
      void handle.current?.cancel();
      handle.current = null;
    };
  }, [begin]);

  const close = useCallback(async () => {
    generation.current++;
    setStopping(true);
    await handle.current?.cancel();
    handle.current = null;
    onClose();
  }, [onClose]);

  // Focus moves into the view, the editor behind it is inert and hidden from assistive technology, and focus goes back where it was.
  useEffect(() => {
    const element = dialog.current;
    if (!element) return;
    const previous = document.activeElement as HTMLElement | null;
    const behind = Array.from(element.parentElement?.children ?? []).filter((sibling) => sibling !== element && !sibling.hasAttribute('inert'));
    for (const sibling of behind) {
      sibling.setAttribute('inert', '');
      sibling.setAttribute('aria-hidden', 'true');
    }
    element.focus();
    return () => {
      for (const sibling of behind) {
        sibling.removeAttribute('inert');
        sibling.removeAttribute('aria-hidden');
      }
      if (previous?.isConnected) previous.focus();
    };
  }, []);

  // Paint the picture: whenever a new one arrives or the brightness changes (tone mapping of the stored HDR image, no re-render).
  const version = progress?.previewVersion ?? 0;
  useEffect(() => {
    if (version === 0 || !handle.current) return;
    const picture = handle.current.rgba(ev, colour);
    const target = canvas.current;
    const context = target?.getContext('2d');
    if (!picture || !target || !context || typeof ImageData === 'undefined') return;
    target.width = picture.width;
    target.height = picture.height;
    context.putImageData(new ImageData(picture.data as Uint8ClampedArray<ArrayBuffer>, picture.width, picture.height), 0, 0);
  }, [version, ev, colour, outcome]);

  const restart = async (choice: RenderSizeChoice) => {
    setSize(choice);
    generation.current++;
    clearRun();
    await handle.current?.cancel();
    handle.current = null;
    void begin(choice);
  };

  const deliver = useCallback(
    async (mode: 'save' | 'share') => {
      if (!handle.current) return;
      setBusy(mode);
      setError('');
      try {
        await services.deliver(await handle.current.png(ev, colour), `${designName} render`, mode);
      } catch {
        setError(t('render.saveFailed'));
      } finally {
        setBusy(null);
      }
    },
    [services, designName, ev, colour, t],
  );

  const finishedNow = outcome?.status === 'done';
  // Keys: Escape closes, Tab stays inside, Ctrl/Cmd+S saves the picture (and never the browser's "save page").
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        void close();
      } else if ((event.ctrlKey || event.metaKey) && !event.altKey && event.key.toLowerCase() === 's') {
        event.preventDefault();
        event.stopPropagation();
        if (finishedNow && !busy) void deliver('save');
      } else if (event.key === 'Tab' && dialog.current) {
        const items = [...dialog.current.querySelectorAll<HTMLElement>(FOCUSABLE)];
        if (items.length === 0) {
          event.preventDefault();
          return;
        }
        const first = items[0]!;
        const last = items[items.length - 1]!;
        const active = document.activeElement;
        if (event.shiftKey && (active === first || active === dialog.current)) {
          event.preventDefault();
          last.focus();
        } else if (!event.shiftKey && (active === last || !dialog.current.contains(active))) {
          event.preventDefault();
          first.focus();
        }
      }
    };
    document.addEventListener('keydown', onKey, true);
    return () => document.removeEventListener('keydown', onKey, true);
  }, [close, deliver, finishedNow, busy]);

  const sessionStage = stage.kind === 'session';
  const unsupported: RenderCapabilityReason | null =
    stage.kind === 'unsupported' ? stage.reason : outcome?.status === 'unsupported' ? outcome.reason : null;
  const failed = outcome?.status === 'failed' ? outcome : null;
  const running = sessionStage && !outcome && progress !== null;
  const canStop = running && progress.phase !== 'denoising';
  const finished = outcome?.status === 'done';
  const percent = progress ? Math.round(progress.fraction * 100) : 0;
  const phaseText = stopping ? t('render.stopping') : progress?.waiting ? t('render.hiddenTab') : progress ? t(`render.phase.${progress.phase}`) : t('render.phase.preparing');
  const progressText = progress?.phase === 'accumulating' ? t('render.progress', { percent, seconds: Math.round(progress.seconds) }) : '';
  // Screen readers hear the progress at most every 5 s; a change of phase (done, failed) is announced at once.
  const throttled = useThrottled(`${phaseText} ${progressText}`.trim(), ANNOUNCE_MS);
  const announced = progress?.phase === 'accumulating' && !stopping ? throttled : `${phaseText} ${progressText}`.trim();

  return (
    <div
      ref={dialog}
      role="dialog"
      aria-modal="true"
      aria-label={t('render.title')}
      tabIndex={-1}
      data-testid="render-view"
      data-phase={progress?.phase ?? stage.kind}
      data-samples={progress ? progress.samples.toFixed(1) : '0'}
      data-seconds={progress ? progress.seconds.toFixed(1) : '0'}
      data-outcome={outcome?.status ?? ''}
      data-denoised={outcome?.status === 'done' ? String(outcome.denoised) : ''}
      data-denoise-error={outcome?.status === 'done' ? (outcome.denoiseError ?? '') : ''}
      data-failure={outcome?.status === 'failed' ? `${outcome.reason}: ${outcome.message}` : outcome?.status === 'unsupported' ? `${outcome.reason}${outcome.detail ? `: ${outcome.detail}` : ''}` : ''}
      className="fixed inset-0 z-50 flex flex-col bg-ink-950 text-ink-50 outline-none"
    >
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <h2 className="text-base font-semibold">{t('render.title')}</h2>
        <Button variant="ghost" size="sm" className="text-ink-50 hover:bg-ink-900" onClick={() => void close()} aria-label={t('render.close')} disabled={stopping}>
          <X className="size-4" aria-hidden />
          {t('render.close')}
        </Button>
      </div>

      <div className="flex min-h-0 flex-1 items-center justify-center px-4">
        {stage.kind === 'checking' && (
          <p className="flex items-center gap-2 text-sm" role="status">
            <Loader2 className="size-4 animate-spin" aria-hidden />
            {t('render.checking')}
          </p>
        )}
        {unsupported && (
          <div role="alert" className="max-w-md space-y-1 text-center">
            <p className="text-lg font-semibold">{t('render.unsupportedTitle')}</p>
            <p className="text-sm text-ink-300">{t(`render.reasons.${unsupported}`)}</p>
          </div>
        )}
        {stage.kind === 'error' && (
          <div role="alert" className="max-w-md space-y-2 text-center">
            <p className="text-lg font-semibold">{t('render.failureTitle')}</p>
            <p className="text-sm text-ink-300">{t('render.failures.PREPARE_FAILED')}</p>
            <Button variant="secondary" size="sm" onClick={() => void restart(size)}>
              {t('render.retry')}
            </Button>
          </div>
        )}
        {stage.kind === 'refused' && (
          <div role="alert" className="max-w-md space-y-1 text-center">
            <p className="text-lg font-semibold">{t('render.refusalTitle')}</p>
            <p className="text-sm text-ink-300">{t(`render.refusals.${stage.reason}`)}</p>
          </div>
        )}
        {sessionStage && !unsupported && (
          <canvas
            ref={canvas}
            role="img"
            aria-label={t('render.imageAlt')}
            data-testid="render-image"
            className={cn('h-auto max-h-full w-auto max-w-full rounded-lg bg-ink-900', version === 0 && 'min-h-40 min-w-64')}
          />
        )}
      </div>

      {sessionStage && !unsupported && (
        <div className="space-y-3 px-4 pb-4 pt-3">
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-sm">
            <span aria-hidden data-testid="render-phase">
              {phaseText}
            </span>
            {progressText && !stopping && !progress?.waiting && (
              <>
                <span aria-hidden data-testid="render-progress">
                  {progressText}
                </span>
                {progress!.remainingSeconds !== null && progress!.remainingSeconds > 0 && (
                  <span aria-hidden className="text-ink-300">
                    {t('render.remaining', { seconds: Math.ceil(progress!.remainingSeconds) })}
                  </span>
                )}
              </>
            )}
            <span className="sr-only" aria-live="polite" data-testid="render-announce">
              {announced}
            </span>
            {finished && outcome.status === 'done' && !outcome.denoised && <span className="text-amber-300">{t('render.denoiseFailed')}</span>}
          </div>

          {failed && (
            <div role="alert" className="rounded-lg bg-danger-600/30 p-3 text-sm">
              <p className="font-semibold">{t('render.failureTitle')}</p>
              <p>{t(`render.failures.${failed.reason}`)}</p>
            </div>
          )}

          <div className="flex flex-wrap items-center gap-2">
            {canStop && (
              <Button variant="secondary" size="sm" onClick={() => handle.current?.stop()}>
                {t('render.stop')}
              </Button>
            )}
            <Button size="sm" disabled={!finished} loading={busy === 'save'} onClick={() => void deliver('save')}>
              {t('render.save')}
            </Button>
            <Button variant="secondary" size="sm" disabled={!finished} loading={busy === 'share'} onClick={() => void deliver('share')}>
              {t('render.share')}
            </Button>
            {failed && (
              <Button variant="secondary" size="sm" onClick={() => void restart(size)}>
                {t('render.retry')}
              </Button>
            )}
            <label className="ml-auto flex items-center gap-2 text-sm">
              {t('render.brightness')}
              <input
                type="range"
                min={EV_RANGE.min}
                max={EV_RANGE.max}
                step={0.1}
                value={ev}
                disabled={version === 0}
                onChange={(event) => setEv(Number(event.target.value))}
                aria-label={t('render.brightness')}
                aria-valuetext={`${ev > 0 ? '+' : ''}${ev.toFixed(1)} EV`}
                className="w-32 accent-emerald-500 sm:w-48"
              />
            </label>
            <label className="flex items-center gap-2 text-sm">
              {t('render.colour')}
              <span className="text-xs text-ink-300">{t('render.colourWarm')}</span>
              <input
                type="range"
                min={WB_RANGE.min}
                max={WB_RANGE.max}
                step={0.05}
                value={colour}
                disabled={version === 0}
                onChange={(event) => setColour(Number(event.target.value))}
                aria-label={t('render.colour')}
                aria-valuetext={`${colour > 0 ? '+' : ''}${colour.toFixed(2)}`}
                data-testid="render-colour"
                className="w-28 accent-emerald-500 sm:w-40"
              />
              <span className="text-xs text-ink-300">{t('render.colourCool')}</span>
            </label>
            <div role="radiogroup" aria-label={t('render.size')} className="flex items-center gap-1 text-sm">
              {(['standard', 'large'] as const).map((choice) => (
                <button
                  key={choice}
                  type="button"
                  role="radio"
                  aria-checked={size === choice}
                  onClick={() => size !== choice && void restart(choice)}
                  className={cn('h-9 rounded-lg px-3', size === choice ? 'bg-ink-50 text-ink-950' : 'bg-ink-900 text-ink-50 hover:bg-ink-700')}
                >
                  {t(choice === 'standard' ? 'render.sizeStandard' : 'render.sizeLarge')}
                </button>
              ))}
            </div>
          </div>

          {error && (
            <p role="alert" className="text-sm text-amber-300">
              {error}
            </p>
          )}
          {notes.length > 0 && (
            <ul className="space-y-0.5 text-xs text-ink-300" data-testid="render-notes">
              {notes.map((note) => (
                <li key={`${note.key}|${JSON.stringify(note.values ?? {})}`}>{t(note.key, note.values)}</li>
              ))}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
