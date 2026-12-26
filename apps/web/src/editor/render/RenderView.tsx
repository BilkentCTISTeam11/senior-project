import { Loader2, X } from 'lucide-react';
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { useEditorStore } from '../editor.store';
import { useBakeStore } from '../bake/bake.store';
import { BatchQuestion } from '../LeaveGuard';
import { imageErrorKey } from '../share/hostImage';
import { captureImage, deliverImage } from '../share/image';
import { EV_RANGE, WB_RANGE } from './exposure';
import type { RenderSceneReport } from './buildRenderScene';
import type { RenderCapability, RenderCapabilityReason } from './gpuCapability';
import { BatchButton, BatchPanel } from './BatchPanel';
import { defaultCapability, defaultRenderDeps, encodeJpegFromCanvas } from './renderDefaults';
import { installRenderDevReadout, logFinalExposure } from './renderDevReadout';
import { renderNotes, type RenderNote } from './renderNotes';
import { renderableCameras, restoreForRender, type RestoreForRenderResult, type RestoreOptions } from './renderCamera';
import {
  readBudgetChoice,
  RENDER_BUDGET_CHOICES,
  RENDER_SIZE_CHOICES,
  RENDER_SIZES,
  type RenderBudget,
  renderBudget,
  type RenderBudgetChoice,
  type RenderSizeChoice,
  writeBudgetChoice,
} from './renderChoices';
import { type PrepareRefusal, type Prepared, type PrepareResult, prepareRender, type RenderPrepareRequest } from './renderPrepare';
import { type RenderHandle, type RenderOutcome, type RenderPicture, type RenderProgress, startRender } from './renderSession';
import { useRenderUi } from './renderUi.store';
import { ANNOUNCE_MS, useThrottled } from './useThrottled';

/**
 * LV-8i-1d: the full-screen render view. Flow: device check -> camera guard -> session. While the session runs the picture fills in as it
 * converges; Durdur ends the accumulation early (the picture so far is denoised and kept); then Kaydet / Paylaş (the editor's share-image
 * path), the Parlaklık slider (an EV offset on the stored HDR image: no re-render), the size choice (restarts the render), Kapat.
 * S1-04: a third size (Çekim, 2400 px wide), the time budget (Hızlı / Yüksek kalite, remembered per browser) and the camera (the current
 * view or a saved camera the render accepts: restored instantly, rendered with its saved aspect). Each choice restarts the render; the
 * choices stay reachable when the current view or size is refused.
 *
 * The services are injectable so the view is tested without a GPU or a live canvas; `defaultServices` wire the real ones.
 */
export interface RenderServices {
  capability(): Promise<RenderCapability>;
  /** LV-9 1c: may wait (IES profiles); a run that went stale meanwhile releases what it got. */
  prepare(request: RenderPrepareRequest): PrepareResult | Promise<PrepareResult>;
  start(prepared: Prepared, onProgress: (progress: RenderProgress) => void, budget: RenderBudget): RenderHandle;
  deliver(blob: Blob, title: string, mode: 'save' | 'share'): Promise<void>;
  /** S1-04: restores a saved camera instantly and resolves once the live camera is on it (with its saved aspect). */
  restoreCamera(id: string, options?: RestoreOptions): Promise<RestoreForRenderResult>;
  /** S7-05: captures the live baked-lightmap WebGL canvas for instant snapshot rendering. */
  captureSnapshot?: () => Promise<Blob>;
  /** PRO-V1-7b: a finished picture of a batch as it is stored, and a small one for its row. */
  encodeJpeg?(picture: RenderPicture): Promise<{ jpeg: Blob; preview: HTMLCanvasElement | null }>;
}

export const defaultServices: RenderServices = {
  capability: defaultCapability,
  prepare: (request) => prepareRender(request),
  start: (prepared, onProgress, budget) =>
    startRender(
      {
        scene: prepared.scene,
        camera: prepared.camera,
        width: prepared.width,
        height: prepared.height,
        onProgress,
        release: prepared.release,
        illuminant: prepared.report.illuminantRgb,
        night: prepared.night,
        skyOnly: prepared.skyOnly,
        timeCapSeconds: budget.timeCapSeconds,
        denoiseTimeoutMs: budget.denoiseTimeoutMs,
      },
      defaultRenderDeps(prepared.frameLoop),
    ),
  deliver: (blob, title, mode) => deliverImage(blob, title, mode === 'save' ? { download: true } : {}),
  restoreCamera: (id, options) => restoreForRender(id, options),
  captureSnapshot: captureImage,
  encodeJpeg: encodeJpegFromCanvas,
};

/**
 * S1-04 e2e seam, dev server only (dropped from a production build with `import.meta.env.DEV`): a browser test without WebGPU replaces the
 * device check and the session start (`window.__keyifRenderStub`); the hand-over (`prepare`) and the camera restore stay real.
 */
type RenderStub = Partial<Pick<RenderServices, 'capability' | 'start'>>;
// A ternary on the literal flag, so a production build drops the seam (and its name) entirely.
const servicesForPage: () => RenderServices = import.meta.env.DEV
  ? () => {
      const stub = typeof window === 'undefined' ? undefined : (window as unknown as { __keyifRenderStub?: RenderStub }).__keyifRenderStub;
      return stub ? { ...defaultServices, ...stub } : defaultServices;
    }
  : () => defaultServices;

type Refusal = PrepareRefusal | 'CAMERA_NOT_READY';
type Stage =
  | { kind: 'checking' }
  | { kind: 'error' }
  | { kind: 'unsupported'; reason: RenderCapabilityReason }
  | { kind: 'refused'; reason: Refusal }
  | { kind: 'session' }
  /** PRO-V1-7b: the panel of a batch, and the view after it was closed: nothing starts by itself. */
  | { kind: 'batch' }
  | { kind: 'idle' }
  | { kind: 'baked-snapshot'; blob: Blob; url: string };

const FOCUSABLE = 'a[href], button:not(:disabled), input:not(:disabled), select:not(:disabled), [tabindex="0"]';

/** A placed item's product name for the notes; falls back to the object's own name. */
function itemName(itemId: string | undefined, fallback: string): string {
  const state = useEditorStore.getState();
  const item = itemId ? (state.aiPreview ?? state.scene)?.items.find((candidate) => candidate.id === itemId) : undefined;
  return (item && state.products[item.productId]?.name) || fallback;
}

/** The notes of a batch picture, as under a single render. */
const batchNotes = ({ report }: { report: RenderSceneReport | null }): RenderNote[] => (report ? renderNotes(report, itemName) : []);

const SIZE_LABEL: Record<RenderSizeChoice, string> = { standard: 'render.sizeStandard', large: 'render.sizeLarge', shot: 'render.sizeShot' };
const BUDGET_LABEL: Record<RenderBudgetChoice, string> = { fast: 'render.budgetFast', quality: 'render.budgetQuality' };

export function RenderView({ onClose, services: injected }: { onClose: () => void; services?: RenderServices }) {
  const { t } = useTranslation();
  const services = useMemo(() => injected ?? servicesForPage(), [injected]);
  const designName = useEditorStore((s) => s.name);
  const room = useEditorStore((s) => s.room);
  const savedCameras = useEditorStore((s) => s.scene?.cameras);
  const shownScene = useEditorStore((s) => s.aiPreview ?? s.scene);
  const hasBakedLightmap = useBakeStore((s) => s.activeBake !== null && s.lightmapApplied);
  const snapshotUrlRef = useRef<string | null>(null);
  const revokeSnapshot = useCallback(() => {
    if (snapshotUrlRef.current) {
      URL.revokeObjectURL(snapshotUrlRef.current);
      snapshotUrlRef.current = null;
    }
  }, []);
  useEffect(() => () => revokeSnapshot(), [revokeSnapshot]);
  const cameras = useMemo(() => renderableCameras(room, savedCameras, shownScene), [room, savedCameras, shownScene]);
  const allCameras = savedCameras ?? [];
  // PRO-V1-7b D13, D14: the user's own design, no open AI proposal, and a server that stores renders. The plan is looked at in `BatchButton`.
  const batchOffered = useEditorStore((s) => s.projectRendersEnabled && !s.readOnly && s.aiPhase === 'idle') && cameras.length > 0;
  const batchPanel = useRef<{ dispose(): Promise<void> } | null>(null);
  /** What to do when the question about a running batch is answered with "leave". */
  const [asking, setAsking] = useState<{ run: () => void } | null>(null);
  const batchPending = useRenderUi((s) => s.batchPending);
  const guarded = useCallback((run: () => void) => {
    if (useRenderUi.getState().batchPending > 0) setAsking({ run });
    else run();
  }, []);
  /** The question goes with its answer, so that the action runs once. */
  const leave = useCallback(() => {
    setAsking(null);
    asking?.run();
  }, [asking]);
  // The batch finished while it was asked about: nothing is lost any more.
  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (asking && batchPending === 0) leave();
  }, [asking, batchPending, leave]);
  const dialog = useRef<HTMLDivElement>(null);
  const canvas = useRef<HTMLCanvasElement>(null);
  const handle = useRef<RenderHandle | null>(null);
  /** The saved-camera wait of the current run; aborted (its poll timer cleared) when the run ends. */
  const restoreAbort = useRef<AbortController | null>(null);
  const generation = useRef(0);
  const [stage, setStage] = useState<Stage>({ kind: 'checking' });
  const [progress, setProgress] = useState<RenderProgress | null>(null);
  const [outcome, setOutcome] = useState<RenderOutcome | null>(null);
  const [notes, setNotes] = useState<RenderNote[]>([]);
  const [ev, setEv] = useState(0);
  /** The Renk slider: -1 Sıcak .. +1 Soğuk around the automatic white balance (0). */
  const [colour, setColour] = useState(0);
  const [size, setSize] = useState<RenderSizeChoice>('standard');
  const [budget, setBudget] = useState<RenderBudgetChoice>(readBudgetChoice);
  /** The saved camera rendered from; null = the current view. */
  const [cameraId, setCameraId] = useState<string | null>(null);
  /** The output size of the prepared render (data-width / data-height). */
  const [dims, setDims] = useState<{ width: number; height: number } | null>(null);
  const initialBudget = useRef(budget);
  const [busy, setBusy] = useState<'save' | 'share' | null>(null);
  const [error, setError] = useState('');
  const [stopping, setStopping] = useState(false);

  /** Back to "checking" with nothing from the previous run (restart, retry, another size). */
  const clearRun = () => {
    revokeSnapshot();
    setOutcome(null);
    setProgress(null);
    setNotes([]);
    setError('');
    setDims(null);
    setStage({ kind: 'checking' });
  };

  /** S7-05 (Architect B5): captures the live baked-lightmap WebGL canvas instantly (< 200 ms). */
  const captureFromBake = async () => {
    const capture = services.captureSnapshot ?? captureImage;
    const run = ++generation.current;
    restoreAbort.current?.abort();
    await handle.current?.cancel();
    handle.current = null;
    if (generation.current !== run) return;
    setError('');
    try {
      const blob = await capture();
      if (generation.current !== run) return;
      revokeSnapshot();
      const url = URL.createObjectURL(blob);
      snapshotUrlRef.current = url;
      setOutcome(null);
      setProgress(null);
      setStage({ kind: 'baked-snapshot', blob, url });
    } catch {
      if (generation.current === run) setError(t('render.saveFailed'));
    }
  };

  const begin = useCallback(
    async (choice: RenderSizeChoice, budgetChoice: RenderBudgetChoice, camera: string | null) => {
      const run = ++generation.current;
      const stale = () => generation.current !== run;
      try {
        const capability = await services.capability();
        if (stale()) return;
        if (!capability.ok) {
          setStage({ kind: 'unsupported', reason: capability.reason });
          return;
        }
        // S1-04: a saved camera lands at once; the render waits until the live camera is on it, then renders with its saved aspect.
        let aspect: number | undefined;
        if (camera !== null) {
          const waiting = new AbortController();
          restoreAbort.current = waiting;
          const restored = await services.restoreCamera(camera, { isStale: stale, signal: waiting.signal });
          if (restoreAbort.current === waiting) restoreAbort.current = null;
          if (stale()) return;
          if (!restored.ok) {
            setStage({ kind: 'refused', reason: 'CAMERA_NOT_READY' });
            return;
          }
          aspect = restored.aspect;
        }
        const prepared = await services.prepare({ ...RENDER_SIZES[choice], ...(aspect !== undefined ? { aspect } : {}) });
        if (stale()) {
          if (prepared.ok) prepared.release();
          return;
        }
        if (!prepared.ok) {
          setStage({ kind: 'refused', reason: prepared.reason });
          return;
        }
        setDims({ width: prepared.width, height: prepared.height });
        let started: RenderHandle;
        try {
          started = services.start(
            prepared,
            (next) => {
              if (generation.current === run) setProgress(next);
            },
            renderBudget(budgetChoice, prepared.width, prepared.height),
          );
        } catch (error) {
          prepared.release();
          throw error;
        }
        setNotes(renderNotes(prepared.report, itemName));
        setStage({ kind: 'session' });
        handle.current = started;
        void started.done.then((result) => {
          // PRO-V1-7b D19: also for a render that nobody waits for any more.
          if (result.status === 'failed' && result.reason === 'DEVICE_LOST') useRenderUi.getState().markGpuLost();
          if (generation.current !== run) return;
          setOutcome(result);
          // S7-07c dev aid (owner-approved): one console line per final picture, never per preview.
          if (result.status === 'done') logFinalExposure(started.exposureInfo());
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
    void begin('standard', initialBudget.current, null);
    return () => {
      // The counter and the handle are plain refs on purpose: the cleanup must see the latest values, not the ones from the mount.
      // eslint-disable-next-line react-hooks/exhaustive-deps
      generation.current++;
      restoreAbort.current?.abort();
      void handle.current?.cancel();
      handle.current = null;
    };
  }, [begin]);

  // S7-07c dev aid (owner-approved): `window.__renodaRender.exposureInfo()` in the console while the view is open, any build.
  useEffect(() => installRenderDevReadout(() => handle.current?.exposureInfo() ?? null), []);

  /** The session is being released and the user's view put back: closing and "back" wait for it. */
  const ending = useRef(false);
  const closeNow = useCallback(async () => {
    if (ending.current) return;
    ending.current = true;
    generation.current++;
    restoreAbort.current?.abort();
    setStopping(true);
    await Promise.all([handle.current?.cancel(), batchPanel.current?.dispose()]);
    handle.current = null;
    onClose();
  }, [onClose]);
  const close = useCallback(() => guarded(() => void closeNow()), [guarded, closeNow]);

  /** The batch panel in the place of the picture: the single render and everything of it is dropped first. */
  const openBatch = () => {
    generation.current++;
    restoreAbort.current?.abort();
    const running = handle.current;
    handle.current = null;
    clearRun();
    setStage({ kind: 'batch' });
    void running?.cancel();
  };
  const closeBatch = async () => {
    if (ending.current) return;
    ending.current = true;
    await batchPanel.current?.dispose();
    ending.current = false;
    setStage({ kind: 'idle' });
    // The panel's own control is gone with it.
    dialog.current?.focus();
  };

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

  /** Any choice restarts: the running render is cancelled first (that resumes the live frame loop the camera restore needs). */
  const restart = async (next: { size?: RenderSizeChoice; budget?: RenderBudgetChoice; camera?: string | null } = {}) => {
    const choice = next.size ?? size;
    const budgetChoice = next.budget ?? budget;
    const camera = next.camera === undefined ? cameraId : next.camera;
    setSize(choice);
    setBudget(budgetChoice);
    setCameraId(camera);
    if (next.budget) writeBudgetChoice(next.budget);
    generation.current++;
    restoreAbort.current?.abort();
    clearRun();
    await handle.current?.cancel();
    handle.current = null;
    void begin(choice, budgetChoice, camera);
  };

  const deliver = useCallback(
    async (mode: 'save' | 'share') => {
      if (stage.kind === 'baked-snapshot') {
        setBusy(mode);
        setError('');
        try {
          await services.deliver(stage.blob, `${designName} render`, mode);
        } catch (cause) {
          setError(t(imageErrorKey(cause, 'render.saveFailed')));
        } finally {
          setBusy(null);
        }
        return;
      }
      if (!handle.current) return;
      setBusy(mode);
      setError('');
      try {
        await services.deliver(await handle.current.png(ev, colour), `${designName} render`, mode);
      } catch (cause) {
        setError(t(imageErrorKey(cause, 'render.saveFailed')));
      } finally {
        setBusy(null);
      }
    },
    [stage, services, designName, ev, colour, t],
  );

  const finishedNow = outcome?.status === 'done' || stage.kind === 'baked-snapshot';
  // Keys: Escape closes, Tab stays inside, Ctrl/Cmd+S saves the picture (and never the browser's "save page").
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      // A question over the view (a running batch) has its own Escape and Tab.
      if ((event.target as Element | null)?.closest?.('[role="alertdialog"]')) return;
      if (event.key === 'Escape') {
        event.preventDefault();
        event.stopPropagation();
        close();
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

  const radio = (selected: boolean) => cn('h-9 rounded-lg px-3', selected ? 'bg-ink-50 text-ink-950' : 'bg-ink-900 text-ink-50 hover:bg-ink-700');
  // S1-04: size, time budget and camera. Each restarts the render; shown with the session and with a refusal (so a refused view or size
  // can be left by another choice).
  const choices = (
    <>
      <div role="radiogroup" aria-label={t('render.size')} className="flex items-center gap-1 text-sm">
        {RENDER_SIZE_CHOICES.map((choice) => (
          <button key={choice} type="button" role="radio" aria-checked={size === choice} onClick={() => size !== choice && void restart({ size: choice })} className={radio(size === choice)}>
            {t(SIZE_LABEL[choice])}
          </button>
        ))}
      </div>
      <div role="radiogroup" aria-label={t('render.budget')} className="flex items-center gap-1 text-sm">
        {RENDER_BUDGET_CHOICES.map((choice) => (
          <button key={choice} type="button" role="radio" aria-checked={budget === choice} onClick={() => budget !== choice && void restart({ budget: choice })} className={radio(budget === choice)}>
            {t(BUDGET_LABEL[choice])}
          </button>
        ))}
      </div>
      {cameras.length > 0 && (
        <label className="flex items-center gap-2 text-sm">
          {t('render.camera')}
          <select
            value={cameraId ?? ''}
            onChange={(event) => void restart({ camera: event.target.value === '' ? null : event.target.value })}
            data-testid="render-camera"
            className="h-9 max-w-48 rounded-lg bg-ink-900 px-2 text-ink-50"
          >
            <option value="">{t('render.cameraCurrent')}</option>
            {cameras.map((camera) => (
              <option key={camera.id} value={camera.id}>
                {camera.name}
              </option>
            ))}
          </select>
        </label>
      )}
      {batchOffered && <BatchButton onOpen={openBatch} />}
    </>
  );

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
      data-width={dims?.width ?? ''}
      data-height={dims?.height ?? ''}
      data-denoised={outcome?.status === 'done' ? String(outcome.denoised) : ''}
      data-denoise-error={outcome?.status === 'done' ? (outcome.denoiseError ?? '') : ''}
      data-failure={outcome?.status === 'failed' ? `${outcome.reason}: ${outcome.message}` : outcome?.status === 'unsupported' ? `${outcome.reason}${outcome.detail ? `: ${outcome.detail}` : ''}` : ''}
      className="fixed inset-0 z-50 flex flex-col bg-ink-950 text-ink-50 outline-none"
    >
      <div className="flex items-center justify-between gap-3 px-4 py-3">
        <h2 className="text-base font-semibold">{t('render.title')}</h2>
        <Button variant="ghost" size="sm" className="text-ink-50 hover:bg-ink-900" onClick={close} aria-label={t('render.close')} disabled={stopping}>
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
        {unsupported && stage.kind !== 'baked-snapshot' && (
          <div role="alert" className="max-w-md space-y-3 text-center">
            <div className="space-y-1">
              <p className="text-lg font-semibold">{t('render.unsupportedTitle')}</p>
              <p className="text-sm text-ink-300">{t(`render.reasons.${unsupported}`)}</p>
            </div>
            {hasBakedLightmap && (
              <Button variant="primary" size="sm" data-testid="render-from-bake-btn" onClick={() => void captureFromBake()}>
                {t('editor.bake.renderFromBake')}
              </Button>
            )}
            {error && <p className="text-xs text-danger-400">{error}</p>}
          </div>
        )}
        {stage.kind === 'error' && (
          <div role="alert" className="max-w-md space-y-2 text-center">
            <p className="text-lg font-semibold">{t('render.failureTitle')}</p>
            <p className="text-sm text-ink-300">{t('render.failures.PREPARE_FAILED')}</p>
            <Button variant="secondary" size="sm" onClick={() => void restart()}>
              {t('render.retry')}
            </Button>
            <div className="flex flex-wrap items-center justify-center gap-2 pt-2">{choices}</div>
          </div>
        )}
        {stage.kind === 'idle' && (
          <div className="flex flex-wrap items-center justify-center gap-2" data-testid="render-idle">
            <Button size="sm" onClick={() => void restart()}>
              {t('render.batch.single')}
            </Button>
            {choices}
          </div>
        )}
        {stage.kind === 'batch' && (
          <BatchPanel
            cameras={allCameras}
            usable={cameras}
            look={{ size, budget, ev, colour }}
            services={services}
            sizeLabel={SIZE_LABEL}
            budgetLabel={BUDGET_LABEL}
            notesOf={batchNotes}
            guarded={guarded}
            onBack={() => void closeBatch()}
            control={batchPanel}
          />
        )}
        {stage.kind === 'refused' && (
          <div className="max-w-xl space-y-3 text-center">
            <div role="alert" className="space-y-1">
              <p className="text-lg font-semibold">{t('render.refusalTitle')}</p>
              <p className="text-sm text-ink-300">{t(`render.refusals.${stage.reason}`)}</p>
            </div>
            {/* Picking the same camera again fires no change event: a not-ready saved camera gets its own retry. */}
            {stage.reason === 'CAMERA_NOT_READY' && (
              <Button variant="secondary" size="sm" onClick={() => void restart()}>
                {t('render.retry')}
              </Button>
            )}
            <div className="flex flex-wrap items-center justify-center gap-2" data-testid="render-choices">
              {choices}
              {hasBakedLightmap && (
                <Button variant="primary" size="sm" data-testid="render-from-bake-btn" onClick={() => void captureFromBake()}>
                  {t('editor.bake.renderFromBake')}
                </Button>
              )}
            </div>
          </div>
        )}
        {stage.kind === 'baked-snapshot' && (
          <img
            src={stage.url}
            alt={t('render.imageAlt')}
            data-testid="render-baked-snapshot-img"
            className="h-auto max-h-full w-auto max-w-full rounded-lg bg-ink-900 object-contain"
          />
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

      {stage.kind === 'baked-snapshot' && (
        <div className="space-y-3 px-4 pb-4 pt-3">
          <p className="text-sm text-emerald-300">{t('editor.bake.renderFromBakeHint')}</p>
          <div className="flex flex-wrap items-center gap-2">
            <Button size="sm" loading={busy === 'save'} onClick={() => void deliver('save')}>
              {t('render.save')}
            </Button>
            <Button variant="secondary" size="sm" loading={busy === 'share'} onClick={() => void deliver('share')}>
              {t('render.share')}
            </Button>
          </div>
          {error && <p className="text-xs text-danger-400">{error}</p>}
        </div>
      )}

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
            {hasBakedLightmap && (
              <Button variant="secondary" size="sm" data-testid="render-from-bake-btn" onClick={() => void captureFromBake()}>
                {t('editor.bake.renderFromBake')}
              </Button>
            )}
            {failed && (
              <Button variant="secondary" size="sm" onClick={() => void restart()}>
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
            {choices}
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
      {asking && <BatchQuestion cameras={batchPending} onStay={() => setAsking(null)} onLeave={leave} />}
    </div>
  );
}
