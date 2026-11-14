import { useQueryClient } from '@tanstack/react-query';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiErrorMessage } from '../../../admin/components/apiErrorMessage';
import { AdminCard } from '../../../admin/components/AdminCard';
import { EmptyState, ErrorState } from '../../../admin/components/StateViews';
import { StatusChip } from '../../../admin/components/StatusChip';
import {
  calibrationKey, type CalibrationLabel, type CalibrationTask, putLabels, type TaskBasis, type TaskState, useCalibrationTasks, useThresholdReport,
} from '../../../admin/matchCalibration.api';
import { formatBoxCm, formatDeltaCm, formatScore, keyAction, nextUnlabelled, skipRest, stateCounts, withLabel } from '../../../admin/matchCalibration.logic';
import { adminButton, adminControl } from '../../../admin/styles';
import { Button } from '../../../components/ui/Button';
import { cn } from '../../../lib/cn';
import { CropImage } from './CropImage';

const LABELS: { label: Exclude<CalibrationLabel, 'SKIP'>; key: string; tone: string }[] = [
  { label: 'SAME', key: 'A', tone: 'border-emerald-500' },
  { label: 'SIMILAR', key: 'B', tone: 'border-copper-500' },
  { label: 'DIFFERENT', key: 'F', tone: 'border-danger-600' },
];
const firstOpen = (task: CalibrationTask | undefined) => Math.max(0, task?.candidates.findIndex((c) => c.label === null) ?? 0);

/** What Z undoes: the labels one action wrote (one for A/B/F, the skipped candidates for S) with the labels they had before. */
interface Undo { taskKey: string; items: { productId: string; prev: CalibrationLabel | null }[] }

/** M9-4 P1d spec 5: crop beside up to three candidates, keyboard-first labelling (A aynı, B benzer, F farklı, S atla, Z geri al, 1-3 aday, J/K nesne). */
export function LabelTab() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [state, setState] = useState<TaskState>('open');
  const [basis, setBasis] = useState<TaskBasis>('photo');
  const [family, setFamily] = useState<string | null>(null);
  const [cursor, setCursor] = useState<string | null>(null);
  const query = useCalibrationTasks(state, basis, family, cursor);
  const report = useThresholdReport();
  const [tasks, setTasks] = useState<CalibrationTask[]>([]);
  const [snapshot, setSnapshot] = useState({ open: 0, done: 0, skipped: 0 });
  const [index, setIndex] = useState(0);
  const [active, setActive] = useState(0);
  const [announce, setAnnounce] = useState('');
  const [error, setError] = useState<unknown>(null);
  const [help, setHelp] = useState(false);
  const [shortcuts, setShortcuts] = useState(true);
  const [undoItem, setUndoItem] = useState<Undo | null>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusPending = useRef(false);
  const chain = useRef<Promise<void>>(Promise.resolve());
  const tasksRef = useRef(tasks);
  useEffect(() => { tasksRef.current = tasks; });

  // New server data (first load, refetch, another filter or page): the session restarts from it. `dataUpdatedAt` also moves on an identical refetch, so a
  // failed save (which refetches) always brings the screen back to what the server holds. Setting state while rendering is React's reset-on-change pattern.
  const [seen, setSeen] = useState(0);
  if (query.data && query.dataUpdatedAt !== seen) {
    setSeen(query.dataUpdatedAt);
    setTasks(query.data.items);
    setSnapshot(stateCounts(query.data.items));
    setIndex(0);
    setActive(firstOpen(query.data.items[0]));
    setUndoItem(null);
  }

  const task = tasks[index];
  const progress = query.data?.progress;
  const local = stateCounts(tasks);
  const labelled = (progress?.labelled ?? 0) + (local.done - snapshot.done);
  const skippedCount = (progress?.skipped ?? 0) + (local.skipped - snapshot.skipped);
  const total = progress?.total ?? 0;

  const remember = setUndoItem;
  const say = useCallback((msg: string) => setAnnounce((prev) => (prev === msg ? `${msg}\u200b` : msg)), []);

  /** Saves in order (one request after the other), once more on a failure; a final failure refetches, which restores the server's state. */
  const persist = useCallback((runId: string, capturedId: string, entries: { productId: string; label: CalibrationLabel | 'CLEAR' }[]) => {
    chain.current = chain.current.then(async () => {
      try {
        try { await putLabels(runId, capturedId, entries); } catch { await putLabels(runId, capturedId, entries); }
        setError(null);
        say(t('admin.matchCal.saved'));
        void qc.invalidateQueries({ queryKey: [...calibrationKey, 'thresholds'] });
      } catch (e) {
        setError(e);
        say('');
        void query.refetch();
      }
    });
  }, [qc, query, say, t]);

  const goTo = useCallback((i: number) => {
    const list = tasksRef.current;
    const clamped = Math.min(Math.max(0, i), list.length);
    focusPending.current = true;
    setIndex(clamped);
    setActive(firstOpen(list[clamped]));
  }, []);
  // the heading takes focus after the new task has rendered (never before: a screen reader would read the old text)
  useEffect(() => {
    if (focusPending.current) { focusPending.current = false; headingRef.current?.focus(); }
  }, [index, tasks]);

  const labelAt = useCallback((candidate: number, label: Exclude<CalibrationLabel, 'SKIP'>) => {
    const cur = tasksRef.current[index];
    const cand = cur?.candidates[candidate];
    if (!cur || !cand) return;
    const updated = withLabel(cur, cand.productId, label);
    remember({ taskKey: cur.key, items: [{ productId: cand.productId, prev: cand.label }] });
    setTasks((l) => l.map((x) => (x.key === cur.key ? updated : x)));
    persist(cur.runId, cur.capturedId, [{ productId: cand.productId, label }]);
    const next = nextUnlabelled(updated.candidates, candidate);
    if (next !== null) setActive(next);
    else goTo(index + 1);
  }, [goTo, index, persist, remember]);

  const skip = useCallback(() => {
    const cur = tasksRef.current[index];
    if (!cur) return;
    const { task: updated, entries } = skipRest(cur);
    if (!entries.length) return goTo(index + 1);
    remember({ taskKey: cur.key, items: entries.map((e) => ({ productId: e.productId, prev: null })) });
    setTasks((l) => l.map((x) => (x.key === cur.key ? updated : x)));
    persist(cur.runId, cur.capturedId, entries);
    goTo(index + 1);
  }, [goTo, index, persist, remember]);

  const undo = useCallback(() => {
    const u = undoItem;
    if (!u) return;
    const at = tasksRef.current.findIndex((x) => x.key === u.taskKey);
    if (at < 0) return remember(null);
    const target = tasksRef.current[at]!;
    remember(null);
    setTasks((l) => l.map((x) => (x.key === u.taskKey ? u.items.reduce((acc, i) => withLabel(acc, i.productId, i.prev), x) : x)));
    focusPending.current = true;
    setIndex(at);
    setActive(Math.max(0, target.candidates.findIndex((c) => c.productId === u.items[0]!.productId)));
    persist(target.runId, target.capturedId, u.items.map((i) => ({ productId: i.productId, label: i.prev ?? 'CLEAR' })));
  }, [persist, remember, undoItem]);

  const handlers = { labelAt, skip, undo, goTo, index, active, candidates: task?.candidates.length ?? 0, shortcuts };
  const handlersRef = useRef(handlers);
  useEffect(() => { handlersRef.current = handlers; });
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const h = handlersRef.current;
      // single-key shortcuts can be switched off (WCAG 2.1.4) and never act behind an open dialog; '?' (help) always works
      if (document.querySelector('[aria-modal="true"]')) return;
      const a = keyAction(e);
      if (!a || (!h.shortcuts && a.type !== 'help')) return;
      e.preventDefault();
      if (a.type === 'label') h.labelAt(h.active, a.label);
      else if (a.type === 'skip') h.skip();
      else if (a.type === 'undo') h.undo();
      else if (a.type === 'next') h.goTo(h.index + 1);
      else if (a.type === 'prev') h.goTo(h.index - 1);
      else if (a.type === 'help') setHelp((v) => !v);
      else if (a.index < h.candidates) setActive(a.index);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const families = report.data?.families ?? [];
  const minN = report.data?.minN ?? 5;
  const message = apiErrorMessage(t, error);
  const stale = !!error && (error as { code?: string }).code === 'TASK_STALE';
  const done = tasks.length > 0 && index >= tasks.length;
  const nextCursor = query.data?.nextCursor ?? null;
  const reload = () => { setCursor(null); void query.refetch(); };
  const filter = <T,>(set: (v: T) => void) => (v: T) => { set(v); setCursor(null); };

  if (query.isError) return <ErrorState error={query.error} onRetry={() => void query.refetch()} />;
  return (
    <div className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1 text-[13px] text-ink-700">
          {t('admin.matchCal.filter.state')}
          <select className={cn(adminControl, 'min-w-36')} value={state} onChange={(e) => filter(setState)(e.target.value as TaskState)}>
            {(['open', 'done', 'skipped', 'all'] as const).map((s) => <option key={s} value={s}>{t(`admin.matchCal.filter.${s}`)}</option>)}
          </select>
        </label>
        <label className="space-y-1 text-[13px] text-ink-700">
          {t('admin.matchCal.filter.basis')}
          <select className={cn(adminControl, 'min-w-48')} value={basis} onChange={(e) => filter(setBasis)(e.target.value as TaskBasis)}>
            {(['photo', 'size'] as const).map((s) => <option key={s} value={s}>{t(`admin.matchCal.filter.${s}`)}</option>)}
          </select>
        </label>
        <label className="space-y-1 text-[13px] text-ink-700">
          {t('admin.matchCal.filter.family')}
          <select className={cn(adminControl, 'min-w-40')} value={family ?? ''} onChange={(e) => filter(setFamily)(e.target.value || null)}>
            <option value="">{t('admin.matchCal.filter.allFamilies')}</option>
            {families.map((f) => <option key={f.family} value={f.family}>{f.family}</option>)}
          </select>
        </label>
        <Button variant="secondary" className={adminButton.secondary} onClick={() => setHelp((v) => !v)} aria-expanded={help} aria-keyshortcuts="?">{t('admin.matchCal.keys.toggle')}</Button>
        <Button variant="secondary" className={adminButton.secondary} role="switch" aria-checked={shortcuts} onClick={() => setShortcuts((v) => !v)}>
          {shortcuts ? t('admin.matchCal.keys.on') : t('admin.matchCal.keys.off')}
        </Button>
      </div>
      <p className={help ? 'rounded-xl border border-ink-200 bg-white px-4 py-3 text-[13px] text-ink-700' : 'text-[12px] text-ink-500'}>{t('admin.matchCal.keys.items')}</p>

      <div className="space-y-1.5">
        <div className="flex flex-wrap items-center justify-between gap-2 text-[13px] text-ink-700">
          <span>{t('admin.matchCal.progress.text', { labelled, total })}{skippedCount > 0 ? ` · ${t('admin.matchCal.progress.skipped', { count: skippedCount })}` : ''}</span>
          {families.length > 0 && (
            <span className="text-ink-500" title={t('admin.matchCal.progress.families', { min: minN })}>
              {families.map((f) => `${f.family} ${f.n}/${minN}`).join(' · ')}
            </span>
          )}
        </div>
        <div role="progressbar" aria-label={t('admin.matchCal.progress.aria')} aria-valuemin={0} aria-valuemax={Math.max(total, 1)} aria-valuenow={Math.min(labelled, Math.max(total, 1))} className="h-2 overflow-hidden rounded-full bg-ink-100">
          <div className="h-full bg-copper-500" style={{ width: `${total ? Math.min(100, (labelled / total) * 100) : 0}%` }} />
        </div>
      </div>

      <p role="status" aria-live="polite" className="sr-only">{announce}</p>
      {message && (
        <p role="alert" className="flex flex-wrap items-center gap-3 rounded-xl border border-danger-600/30 bg-white px-4 py-3 text-sm text-danger-600">
          {stale ? t('admin.matchCal.stale') : `${t('admin.matchCal.saveFailed')} ${message}`}
          <Button variant="secondary" className={adminButton.secondary} onClick={reload}>{t('admin.matchCal.reload')}</Button>
        </p>
      )}

      {query.isLoading ? (
        <p role="status" className="p-6 text-sm text-ink-500">…</p>
      ) : tasks.length === 0 ? (
        <AdminCard><EmptyState title={t('admin.matchCal.empty.title')} hint={t('admin.matchCal.empty.hint')} /></AdminCard>
      ) : done || !task ? (
        <AdminCard>
          <h2 ref={headingRef} tabIndex={-1} className="sr-only">{t('admin.matchCal.empty.pageDone')}</h2>
          <EmptyState
            title={t('admin.matchCal.empty.pageDone')}
            action={(
              <div className="flex flex-wrap justify-center gap-2.5">
                <Button className={adminButton.primary} onClick={reload}>{t('admin.matchCal.reload')}</Button>
                {nextCursor && <Button variant="secondary" className={adminButton.secondary} onClick={() => setCursor(nextCursor)}>{t('admin.matchCal.nextPage')}</Button>}
              </div>
            )}
          />
        </AdminCard>
      ) : (
        <TaskCard task={task} position={index + 1} count={tasks.length} active={active} onActive={setActive} onLabel={labelAt} onSkip={skip} onUndo={undo} canUndo={undoItem !== null} headingRef={headingRef} />
      )}
    </div>
  );
}

function TaskCard({ task, position, count, active, onActive, onLabel, onSkip, onUndo, canUndo, headingRef }: {
  task: CalibrationTask; position: number; count: number; active: number; onActive: (i: number) => void; onLabel: (i: number, l: Exclude<CalibrationLabel, 'SKIP'>) => void;
  onSkip: () => void; onUndo: () => void; canUndo: boolean; headingRef: React.RefObject<HTMLHeadingElement | null>;
}) {
  const { t } = useTranslation();
  return (
    <AdminCard>
      <div className="mb-3 flex flex-wrap items-center gap-2">
        <h2 ref={headingRef} tabIndex={-1} className="text-[17px] font-semibold text-ink-950 focus:outline-none">
          {t('admin.matchCal.task.heading', { room: task.roomName, category: task.category })}
          {task.groupSize > 1 ? ` ${t('admin.matchCal.task.group', { count: task.groupSize })}` : ''}
        </h2>
        <span className="text-[13px] text-ink-500">{t('admin.matchCal.task.position', { n: position, count })}</span>
        {task.approximate && <StatusChip tone="warning">{t('admin.matchCal.task.approximate')}</StatusChip>}
        {task.matchOnly && <StatusChip tone="neutral">{t('admin.matchCal.task.matchOnly')}</StatusChip>}
        {task.basis === 'size' && <StatusChip tone="neutral">{t('admin.matchCal.task.sizeBasis')}</StatusChip>}
        {task.review && <StatusChip tone="info">{t('admin.matchCal.task.review', { state: t(`admin.matchCal.reviewState.${task.review.state}`, { defaultValue: task.review.state }) })}</StatusChip>}
      </div>
      <div className="grid gap-5 md:grid-cols-[minmax(220px,320px)_1fr]">
        <div className="space-y-2">
          <CropImage key={task.key} task={task} />
          <p className="text-[13px] text-ink-700">{t('admin.matchCal.task.box', { size: formatBoxCm(task.box) })}</p>
          {task.reasonTr && <p className="text-[13px] text-ink-500">{task.reasonTr}</p>}
        </div>
        <ul className="grid gap-3 sm:grid-cols-3 md:grid-cols-1 lg:grid-cols-3" aria-label={t('admin.matchCal.tabs.label')}>
          {task.candidates.map((c, i) => (
            <li key={c.productId}>
              <div
                className={cn('flex h-full flex-col gap-2 rounded-xl border-2 bg-white p-3', i === active ? 'border-copper-500' : 'border-ink-200')}
                aria-current={i === active ? 'true' : undefined}
              >
                <button
                  type="button"
                  className="space-y-2 text-left focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-copper-500"
                  aria-label={t('admin.matchCal.task.candidateAria', { n: c.rank, name: c.name ?? t('admin.matchCal.task.unnamed'), score: formatScore(c.score) })}
                  aria-keyshortcuts={String(c.rank)}
                  onClick={() => onActive(i)}
                >
                  {c.thumbnailUrl ? <img src={c.thumbnailUrl} alt="" loading="lazy" className="aspect-square w-full rounded-lg bg-ink-100 object-contain" /> : <div className="aspect-square w-full rounded-lg bg-ink-100" />}
                  <p className="text-[13px] font-semibold text-ink-950">{c.rank}. {c.name ?? t('admin.matchCal.task.unnamed')}</p>
                  <p className="text-[12px] text-ink-700">{t('admin.matchCal.task.score', { score: formatScore(c.score) })}</p>
                  <p className="text-[12px] text-ink-500">{t('admin.matchCal.task.delta', { delta: formatDeltaCm(c.sizeDeltaCm) })}</p>
                  {!c.fits && <p className="text-[12px] text-danger-600">{t('admin.matchCal.task.mayNotFit')}</p>}
                </button>
                {c.label && <p className="text-[12px] font-semibold text-ink-950">{t('admin.matchCal.labels.current', { label: t(`admin.matchCal.labels.${c.label}`) })}</p>}
                <div className="mt-auto flex flex-wrap gap-1.5">
                  {LABELS.map((l) => (
                    <button
                      key={l.label}
                      type="button"
                      aria-pressed={c.label === l.label}
                      aria-keyshortcuts={l.key}
                      onClick={() => onLabel(i, l.label)}
                      className={cn('min-h-11 min-w-11 flex-1 rounded-[10px] border-2 bg-white px-2 text-[13px] font-semibold text-ink-950 hover:bg-ink-100 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-copper-500', l.tone, c.label === l.label && 'bg-ink-100')}
                    >
                      {t(`admin.matchCal.labels.${l.label}`)}
                    </button>
                  ))}
                </div>
              </div>
            </li>
          ))}
        </ul>
      </div>
      <div className="mt-4 flex flex-wrap gap-2.5">
        <Button variant="secondary" className={adminButton.secondary} onClick={onSkip} aria-keyshortcuts="S">{t('admin.matchCal.labels.SKIP')}</Button>
        <Button variant="secondary" className={adminButton.secondary} onClick={onUndo} disabled={!canUndo} aria-keyshortcuts="Z">{t('admin.matchCal.labels.undo')}</Button>
      </div>
    </AdminCard>
  );
}
