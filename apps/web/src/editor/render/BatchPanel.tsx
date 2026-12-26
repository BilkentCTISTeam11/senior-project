import { useQueryClient } from '@tanstack/react-query';
import { ArrowLeft, Loader2 } from 'lucide-react';
import { type FocusEvent, type ReactNode, type RefObject, useEffect, useImperativeHandle, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import type { SavedCamera } from '@keyif/scene-schema';
import { useMe } from '../../auth/auth.api';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { MAX_PROJECT_RENDERS, projectRendersKey, storeProjectRender, useProjectRenderList } from '../../projects/projectRenders.api';
import { homeRetry, useHome } from '../../rooms/homes.api';
import { useBakeStore } from '../bake/bake.store';
import { flushBeforeSwitch } from '../designSwitch';
import { useRoom } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { type Batch, type BatchDeps, type BatchItem, type BatchView, createBatch, unfinished } from './batchRender';
import { borrowEditor } from './batchView';
import type { RenderCapability } from './gpuCapability';
import { RENDER_BUDGET_CHOICES, type RenderBudgetChoice, renderBudget, RENDER_SIZE_CHOICES, RENDER_SIZES, type RenderSizeChoice, renderSizeFor } from './renderChoices';
import type { RenderNote } from './renderNotes';
import { useRenderUi } from './renderUi.store';
import { ANNOUNCE_MS, useThrottled } from './useThrottled';

/**
 * PRO-V1-7b part 2 (docs/tasks/pro/PRO-V1-7b-batch-render.md section 5): the panel of the Render view that renders several saved cameras into
 * the client project. `BatchButton` opens it; both exist only when the server stores project renders and the design is the user's own.
 */
const BUTTON = 'min-h-11';
const LINK = 'inline-flex min-h-11 items-center text-sm font-semibold underline';

/** Offered to an account with the Pro tools only: without them the Render view looks as it always did. */
export function BatchButton({ onOpen }: { onOpen: () => void }) {
  const { t } = useTranslation();
  const me = useMe();
  if (me.data?.entitlements.proTools !== true) return null;
  return (
    <Button variant="secondary" size="sm" className={BUTTON} onClick={onOpen} data-testid="render-batch-open">
      {t('render.batch.open')}
    </Button>
  );
}

/** What the panel takes from the services of the Render view (`RenderServices`). */
export interface BatchServices extends Pick<BatchDeps, 'restoreCamera' | 'prepare' | 'start'> {
  capability(): Promise<RenderCapability>;
  deliver(blob: Blob, title: string, mode: 'save'): Promise<void>;
  encodeJpeg?: BatchDeps['encode'];
}

export interface BatchLook {
  size: RenderSizeChoice;
  budget: RenderBudgetChoice;
  ev: number;
  colour: number;
}

interface PanelProps {
  /** All saved cameras, and the ones Render can use. */
  cameras: readonly SavedCamera[];
  usable: readonly SavedCamera[];
  look: BatchLook;
  services: BatchServices;
  sizeLabel: Record<RenderSizeChoice, string>;
  budgetLabel: Record<RenderBudgetChoice, string>;
  notesOf: (item: BatchItem) => RenderNote[];
  /** Runs an action that ends the batch, after a question when something would be lost. */
  guarded: (action: () => void) => void;
  onBack: () => void;
  /** The view that closes ends the batch first. */
  control: RefObject<{ dispose(): Promise<void> } | null>;
}

interface Project {
  id: string;
  name: string;
}

export function BatchPanel(props: PanelProps) {
  const { t } = useTranslation();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => heading.current?.focus(), []);
  /** The project of a batch: it stays the batch's own when the home leaves the project meanwhile. */
  const [held, setHeld] = useState<Project | null>(null);
  const roomId = useEditorStore((s) => s.roomId);
  const room = useRoom(roomId ?? undefined);
  const homeId = room.data?.homeId ?? undefined;
  const home = useHome(homeId, true, { retry: homeRetry });
  const project = held ?? home.data?.project ?? null;
  const failed = !held && (room.isError || home.isError);
  const loading = !held && !failed && (room.isPending || (homeId !== undefined && home.isPending));
  return (
    <section aria-label={t('render.batch.title')} data-testid="render-batch-panel" className="mx-auto flex size-full max-w-3xl flex-col gap-4 overflow-y-auto overflow-x-hidden pb-6">
      <div className="flex flex-wrap items-center gap-2">
        <Button variant="ghost" size="sm" className={cn(BUTTON, 'text-ink-50 hover:bg-ink-900')} onClick={() => props.guarded(props.onBack)}>
          <ArrowLeft className="size-4" aria-hidden />
          {t('render.batch.back')}
        </Button>
        <h3 ref={heading} tabIndex={-1} className="text-lg font-semibold outline-none">{t('render.batch.title')}</h3>
      </div>
      {loading && <p role="status" className="text-sm">{t('render.batch.projectLoading')}</p>}
      {failed && (
        <div role="alert" className="space-y-2 text-sm">
          <p>{t('render.batch.projectFailed')}</p>
          <Button variant="secondary" size="sm" className={BUTTON} onClick={() => void (room.isError ? room.refetch() : home.refetch())}>{t('render.retry')}</Button>
        </div>
      )}
      {!loading && !failed && !project && (
        <div className="space-y-2 text-sm" data-testid="render-batch-no-project">
          <p className="font-semibold">{t('render.batch.noProject')}</p>
          <p className="text-ink-300">{t(homeId ? 'render.batch.noProjectHow' : 'render.batch.noHomeHow')}</p>
          <Link to="/projects" className={LINK}>{t('render.batch.toProjects')}</Link>
        </div>
      )}
      {project && <ProjectBatch key={project.id} {...props} project={project} hold={setHeld} heading={heading} />}
    </section>
  );
}

const Problem = ({ children }: { children: ReactNode }) => (
  <div role="alert" className="space-y-1 rounded-lg bg-danger-600/30 p-3 text-sm">{children}</div>
);

type Heading = RefObject<HTMLHeadingElement | null>;

function ProjectBatch({ project, hold, heading, cameras, usable, look, services, sizeLabel, budgetLabel, notesOf, guarded, control }: PanelProps & {
  project: Project;
  hold: (project: Project | null) => void;
  heading: Heading;
}) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const stored = useProjectRenderList(project.id);
  const gpuLost = useRenderUi((s) => s.gpuLost);
  const [size, setSize] = useState(look.size);
  const [budget, setBudget] = useState(look.budget);
  const [off, setOff] = useState<ReadonlySet<string>>(new Set());
  const [starting, setStarting] = useState(false);
  const [refusal, setRefusal] = useState<{ text: string; quota?: boolean } | null>(null);
  const [view, setView] = useState<BatchView | null>(null);
  const batch = useRef<Batch | null>(null);
  /** The last batch gives the user's view back: everyone who ends it again waits for the same end. */
  const leaving = useRef<Promise<void>>(Promise.resolve());
  const mounted = useRef(true);

  const chosen = useMemo(() => usable.filter((camera) => !off.has(camera.id)), [usable, off]);
  const room = stored.data ? Math.max(0, MAX_PROJECT_RENDERS - stored.data.length) : null;
  const minutes = Math.ceil(chosen.reduce((sum, camera) => {
    const frame = renderSizeFor(RENDER_SIZES[size], camera.aspect ?? 16 / 9);
    const limit = renderBudget(budget, frame.width, frame.height);
    return sum + (frame.ok ? limit.timeCapSeconds + limit.denoiseTimeoutMs / 1000 : 0);
  }, 0) / 60);

  const pending = view ? unfinished(view) : 0;
  useEffect(() => useRenderUi.getState().setBatchPending(pending), [pending]);
  const drop = () => {
    const current = batch.current;
    if (!current) return leaving.current;
    batch.current = null;
    useRenderUi.getState().setBatchPending(0);
    void queryClient.invalidateQueries({ queryKey: projectRendersKey(project.id) });
    leaving.current = current.dispose();
    return leaving.current;
  };
  useImperativeHandle(control, () => ({ dispose: drop }));
  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
      // The latest batch, not the one of the mount.
      if (batch.current) void drop();
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  // A picture is stored: the project's list and the number of free places have changed.
  const saved = view?.items.filter((item) => item.state === 'saved').length ?? 0;
  useEffect(() => {
    if (saved > 0) void queryClient.invalidateQueries({ queryKey: projectRendersKey(project.id) });
  }, [saved, queryClient, project.id]);
  useWakeLock(view?.status === 'running');
  // The button that was used is gone with the form or the list it stood in.
  const shown = view !== null;
  useEffect(() => {
    if (document.activeElement === document.body) heading.current?.focus();
  }, [shown, heading]);

  const start = async () => {
    setStarting(true);
    setRefusal(null);
    const designId = useEditorStore.getState().designId;
    const flushed = await flushBeforeSwitch(designId ?? '');
    const capability = flushed.ok ? await services.capability() : null;
    if (!mounted.current) return;
    setStarting(false);
    if (!flushed.ok) return setRefusal({ text: flushed.message, quota: flushed.message === t('apiErrors.QUOTA_EXCEEDED') });
    if (capability && !capability.ok) return setRefusal({ text: t(`render.reasons.${capability.reason}`) });
    if (useRenderUi.getState().gpuLost || !designId) return;
    batch.current = createBatch(
      { batchId: crypto.randomUUID(), cameras: chosen, size, budget, ev: look.ev, colour: look.colour },
      {
        frozen: () => {
          const s = useEditorStore.getState();
          return [s.designId, s.aiPreview ?? s.scene, s.room, useBakeStore.getState().viewMode];
        },
        enter: borrowEditor,
        restoreCamera: services.restoreCamera,
        prepare: services.prepare,
        start: services.start,
        encode: services.encodeJpeg!,
        upload: (picture, signal) => storeProjectRender(project.id, { designId, ...picture }, signal),
        gpuLost: () => useRenderUi.getState().gpuLost,
        markGpuLost: () => useRenderUi.getState().markGpuLost(),
      },
      setView,
    );
    hold(project);
    setView(batch.current.view());
  };
  const again = () => guarded(() => void drop().then(() => {
    if (!mounted.current) return;
    setView(null);
    hold(null);
  }));

  if (view) return <BatchProgress view={view} batch={batch} project={project} heading={heading} notesOf={notesOf} deliver={services.deliver} onNew={again} />;

  const radio = (selected: boolean) => cn('min-h-11 rounded-lg px-3 text-sm', selected ? 'bg-ink-50 text-ink-950' : 'bg-ink-900 text-ink-50 hover:bg-ink-700');
  const group = <T extends string>(name: 'size' | 'budget', choices: readonly T[], value: T, label: Record<T, string>, set: (choice: T) => void) => (
    <div role="radiogroup" aria-label={t(`render.${name}`)} className="flex flex-wrap items-center gap-1">
      {choices.map((choice) => (
        <button key={choice} type="button" role="radio" aria-checked={value === choice} onClick={() => set(choice)} className={radio(value === choice)}>
          {t(label[choice])}
        </button>
      ))}
    </div>
  );
  const tooMany = room !== null && chosen.length > room;
  return (
    <>
      <p className="break-words text-sm text-ink-300">{t('render.batch.intoProject', { name: project.name })}</p>
      <fieldset className="space-y-1">
        <legend className="mb-1 text-sm font-semibold">{t('render.batch.cameras')}</legend>
        {cameras.map((camera) => {
          const can = usable.includes(camera);
          return (
            <label key={camera.id} className={cn('flex min-h-11 items-center gap-3 rounded-lg bg-ink-900 px-3 text-sm', !can && 'text-ink-300')}>
              <input
                type="checkbox"
                className="size-5 shrink-0 accent-emerald-500"
                checked={can && !off.has(camera.id)}
                disabled={!can}
                onChange={(event) => setOff((now) => {
                  const next = new Set(now);
                  if (event.target.checked) next.delete(camera.id);
                  else next.add(camera.id);
                  return next;
                })}
              />
              <span className="min-w-0 flex-1 break-words py-1">
                {camera.name}
                {!can && <span className="block text-xs">{t(camera.mode === 'ORBIT' ? 'render.batch.cameraOutside' : 'render.batch.cameraOtherView')}</span>}
              </span>
            </label>
          );
        })}
      </fieldset>
      {group('size', RENDER_SIZE_CHOICES, size, sizeLabel, setSize)}
      {group('budget', RENDER_BUDGET_CHOICES, budget, budgetLabel, setBudget)}
      <p className="text-sm text-ink-300">
        {t('render.batch.look', { ev: `${look.ev > 0 ? '+' : ''}${look.ev.toFixed(1)}`, colour: `${look.colour > 0 ? '+' : ''}${look.colour.toFixed(2)}` })}
        {minutes > 0 && <> {t('render.batch.longest', { count: minutes })}</>}
      </p>
      {gpuLost ? <GpuLost /> : (
        <>
          {tooMany && <Problem>{t('render.batch.full', { max: MAX_PROJECT_RENDERS, count: room })}</Problem>}
          {refusal && (
            <Problem>
              <p>{refusal.text}</p>
              {refusal.quota && <Link to="/plans" className={LINK}>{t('projects.seePlans')}</Link>}
            </Problem>
          )}
          <Button className={cn(BUTTON, 'self-start')} loading={starting} disabled={chosen.length === 0 || tooMany} onClick={() => void start()} data-testid="render-batch-start">
            {t('render.batch.start', { count: chosen.length })}
          </Button>
        </>
      )}
    </>
  );
}

function GpuLost() {
  const { t } = useTranslation();
  return (
    <Problem>
      <p>{t('render.batch.status.gpuLost')}</p>
      <Button variant="secondary" size="sm" className={BUTTON} onClick={() => window.location.reload()}>{t('render.batch.reload')}</Button>
    </Problem>
  );
}

function BatchProgress({ view, batch, project, heading, notesOf, deliver, onNew }: {
  view: BatchView;
  batch: RefObject<Batch | null>;
  project: Project;
  heading: Heading;
  notesOf: PanelProps['notesOf'];
  deliver: BatchServices['deliver'];
  onNew: () => void;
}) {
  const { t } = useTranslation();
  const designName = useEditorStore((s) => s.name);
  const canvas = useRef<HTMLCanvasElement>(null);
  const [downloadFailed, setDownloadFailed] = useState(false);
  const { status, pausedBy, items, busy, pictureVersion } = view;
  const over = status === 'changed' || status === 'gpuLost';
  const saved = items.filter((item) => item.state === 'saved').length;
  const current = items.find((item) => item.state === 'rendering') ?? items.find((item) => item.state === 'saving');

  useEffect(() => {
    const picture = batch.current?.picture();
    const target = canvas.current;
    const context = target?.getContext('2d');
    if (!picture || !target || !context || typeof ImageData === 'undefined') return;
    target.width = picture.width;
    target.height = picture.height;
    context.putImageData(new ImageData(picture.data as Uint8ClampedArray<ArrayBuffer>, picture.width, picture.height), 0, 0);
  }, [batch, pictureVersion]);

  // "Durdur" and "Devam et" take each other's place: the focus goes with them, and to the heading when neither is left.
  const main = useRef<HTMLButtonElement>(null);
  const onMain = useRef(false);
  const mainControl = {
    ref: main,
    size: 'sm' as const,
    onFocus: () => void (onMain.current = true),
    // No blur comes from a button that is taken away, and one from a window that loses the focus: the button keeps its place there.
    onBlur: ({ currentTarget }: FocusEvent) => void (onMain.current = document.activeElement === currentTarget),
  };
  useEffect(() => {
    if (!onMain.current || document.activeElement !== document.body) return;
    onMain.current = main.current !== null;
    (main.current ?? heading.current)?.focus();
  }, [status, heading]);

  const percent = (item: BatchItem) => Math.round((item.progress?.fraction ?? 0) * 100);
  const stateText = (item: BatchItem): string => {
    if (item.state === 'rendering') {
      if (item.progress?.waiting) return t('render.hiddenTab');
      return item.progress?.phase === 'accumulating' ? t('render.batch.percent', { percent: percent(item) }) : t(`render.phase.${item.progress?.phase ?? 'preparing'}`);
    }
    if (item.state === 'failed') return `${t('render.batch.state.failed')} ${t(`render.batch.failure.${item.failure ?? 'PREPARE_FAILED'}`)}`;
    if (item.state === 'unsaved') return `${t('render.batch.state.unsaved')} ${t(`render.batch.problem.${item.problem ?? 'NETWORK'}`)}`;
    if (item.state === 'waiting' && over) return t('render.batch.state.notRendered');
    return t(`render.batch.state.${item.state}`);
  };
  const statusText = status === 'paused' ? t(`render.batch.paused.${pausedBy ?? 'user'}`) : t(`render.batch.status.${status}`, { saved, count: items.length });
  const spoken = `${statusText} ${current ? `${current.name}: ${stateText(current)}` : ''}`.trim();
  const announced = useThrottled(spoken, ANNOUNCE_MS);

  const download = (item: BatchItem) => {
    setDownloadFailed(false);
    void deliver(item.jpeg!, `${designName} ${item.name}`, 'save').catch(() => setDownloadFailed(true));
  };
  return (
    <>
      <div className="sticky top-0 z-10 flex flex-wrap items-center gap-3 bg-ink-950 py-2">
        <span className="text-sm font-semibold" data-testid="render-batch-count">{saved} / {items.length}</span>
        {status === 'running' && <Button key="stop" {...mainControl} variant="secondary" className={BUTTON} onClick={() => batch.current?.pause()}>{t('render.stop')}</Button>}
        {status === 'paused' && (
          // Not `disabled` while the view is on its way back: a disabled button cannot take the focus.
          <Button key="resume" {...mainControl} className={cn(BUTTON, 'aria-disabled:cursor-not-allowed aria-disabled:bg-ink-300')} aria-disabled={busy} onClick={() => !busy && batch.current?.resume()}>
            {busy && <Loader2 className="size-4 animate-spin" aria-hidden />}
            {t('render.batch.resume')}
          </Button>
        )}
        {(over || status === 'finished') && <Link to={`/projects/${project.id}`} className={LINK}>{t('render.batch.toProject')}</Link>}
        {(status === 'changed' || status === 'finished') && !busy && <Button variant="secondary" size="sm" className={BUTTON} onClick={onNew}>{t('render.batch.new')}</Button>}
      </div>
      {status === 'gpuLost' ? <GpuLost /> : <p className="text-sm" data-testid="render-batch-status">{statusText}</p>}
      <span className="sr-only" aria-live="polite" data-testid="render-batch-announce">{announced}</span>
      {status === 'running' && current?.state === 'rendering' && (
        <canvas ref={canvas} role="img" aria-label={t('render.imageAlt')} className="mx-auto max-h-[45vh] w-auto max-w-full shrink-0 rounded-lg bg-ink-900 object-contain" />
      )}
      <ul className="space-y-2">
        {items.map((item) => {
          const notes = notesOf(item);
          return (
            <li key={item.position} data-testid={`render-batch-${item.position}`} data-state={item.state} className="flex flex-col gap-3 rounded-lg bg-ink-900 p-3 text-sm sm:flex-row sm:items-center">
              <Preview canvas={item.preview} />
              <div className="min-w-0 flex-1">
                <p className="break-words font-semibold">{item.name}</p>
                <p className="text-ink-300">{stateText(item)}</p>
                {notes.length > 0 && (
                  <ul className="text-xs text-ink-300">
                    {notes.map((note) => <li key={`${note.key}|${JSON.stringify(note.values ?? {})}`}>{t(note.key, note.values)}</li>)}
                  </ul>
                )}
              </div>
              {(item.jpeg || (item.state === 'failed' && !over)) && (
                <div className="flex flex-wrap gap-2">
                  {(item.state === 'unsaved' || (item.state === 'failed' && !over)) && (
                    <Button variant="secondary" size="sm" className={BUTTON} disabled={status !== 'running' && busy} aria-label={t('render.batch.retryNamed', { name: item.name })} onClick={() => batch.current?.retry(item.position)}>
                      {t('render.retry')}
                    </Button>
                  )}
                  {item.jpeg && (
                    <Button variant="secondary" size="sm" className={BUTTON} aria-label={t('render.batch.downloadNamed', { name: item.name })} onClick={() => download(item)}>
                      {t('render.batch.download')}
                    </Button>
                  )}
                </div>
              )}
            </li>
          );
        })}
      </ul>
      {downloadFailed && <Problem>{t('render.saveFailed')}</Problem>}
    </>
  );
}

/** The small picture is a canvas the encoder drew, put into the row as it is. */
function Preview({ canvas }: { canvas: HTMLCanvasElement | null }) {
  const frame = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (canvas) frame.current?.replaceChildren(canvas);
  }, [canvas]);
  return <div ref={frame} aria-hidden className="flex h-16 w-24 shrink-0 items-center justify-center overflow-hidden rounded bg-ink-950 [&>canvas]:max-h-full [&>canvas]:max-w-full" />;
}

/** The screen stays on while the batch runs, where the browser can do that. A refusal changes nothing. */
function useWakeLock(active: boolean) {
  useEffect(() => {
    if (!active || !('wakeLock' in navigator)) return;
    let lock: { release(): Promise<void> } | null = null;
    let ended = false;
    const ask = () => {
      if (document.visibilityState !== 'visible') return;
      navigator.wakeLock.request('screen').then(
        (granted) => {
          if (ended) void granted.release().catch(() => {});
          else lock = granted;
        },
        () => {},
      );
    };
    ask();
    // The browser takes the lock back when the tab is hidden.
    document.addEventListener('visibilitychange', ask);
    return () => {
      ended = true;
      document.removeEventListener('visibilitychange', ask);
      void lock?.release().catch(() => {});
    };
  }, [active]);
}
