import { type ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useBlocker } from 'react-router';
import { useAuthStore } from '../auth/auth.store';
import { Button } from '../components/ui/Button';
import { useFocusTrap } from '../configurator/useFocusTrap';
import { flushBeforeSwitch } from './designSwitch';
import { useEditorStore } from './editor.store';
import { useRenderUi } from './render/renderUi.store';

/** A save that has no answer by then (offline: it waits for the network) must not hold the person on the page. */
const SAVE_WAIT_MS = 5000;

/**
 * GENEL-15: leaving the editor inside the web app with unsaved work. Closing the tab warns by itself and the phone app asks on its own
 * (`EmbedHost`), but a link or the back button simply left, and the work went with the next design or the closed tab. The design is
 * saved first; only when that fails the person is asked. The trip to the plans page after a refused quota is left alone: it is
 * the editor's own step, and the work is still there on the way back.
 *
 * PRO-V1-7b: a batch of renders that still runs asks here too. One guard for both, because the router keeps one blocker at a time: the design
 * is saved first as always, and one question names what is left.
 */
export function LeaveGuard() {
  const { t } = useTranslation();
  const [reason, setReason] = useState<string | null>(null);
  /** The design is safe (or was never unsaved): only the batch is left to ask about. */
  const [batchOnly, setBatchOnly] = useState(false);
  const cameras = useRenderUi((s) => s.batchPending);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    const { dirty, readOnly } = useEditorStore.getState();
    const quota = (nextLocation.state as { reason?: unknown } | null)?.reason === 'quota';
    // A session that ended goes to the sign-in page; nothing can be saved any more.
    const signedIn = useAuthStore.getState().principal !== null;
    const unsaved = dirty && !readOnly && !quota;
    return (unsaved || useRenderUi.getState().batchPending > 0) && signedIn && nextLocation.pathname !== currentLocation.pathname;
  });
  const blockerRef = useRef(blocker);
  useEffect(() => {
    blockerRef.current = blocker;
  });
  const blocked = blocker.state === 'blocked';
  useEffect(() => {
    if (!blocked) return;
    let active = true;
    const { designId, dirty, readOnly } = useEditorStore.getState();
    /** Nothing of the design is lost; a batch still asks. */
    const saved = () => {
      setReason(null);
      if (useRenderUi.getState().batchPending > 0) setBatchOnly(true);
      else blockerRef.current.proceed?.();
    };
    const reset = () => {
      active = false;
      setReason(null);
      setBatchOnly(false);
    };
    if (!dirty || readOnly) {
      saved();
      return reset;
    }
    const late = setTimeout(() => setReason(t('editor.leaveGuard.noAnswer')), SAVE_WAIT_MS);
    // An answer that comes after the question still counts, unless the person has chosen to stay.
    void flushBeforeSwitch(designId ?? '').then((result) => {
      if (!active) return;
      clearTimeout(late);
      if (result.ok) saved();
      else setReason(result.message);
    });
    return () => {
      clearTimeout(late);
      reset();
    };
    // One save per attempt to leave.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocked]);
  const running = cameras > 0;
  useEffect(() => {
    if (!running) return;
    const onUnload = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, [running]);
  // The batch finished while it was asked about: nothing is lost any more.
  const settled = blocked && batchOnly && !running;
  useEffect(() => {
    if (settled) blockerRef.current.proceed?.();
  }, [settled]);
  if (!blocked || settled || !(reason || batchOnly)) return null;
  const stay = () => blocker.reset?.();
  const leave = () => blocker.proceed?.();
  if (!reason) return <BatchQuestion cameras={cameras} onStay={stay} onLeave={leave} />;
  return (
    <LeaveQuestion title={t('editor.leaveGuard.title')} stay={t('editor.leaveGuard.stay')} leave={t('editor.leaveGuard.leave')} onStay={stay} onLeave={leave}>
      {reason} {t('editor.leaveGuard.body')}
      {running && <> {t('render.batch.leave.also', { count: cameras })}</>}
    </LeaveQuestion>
  );
}

/** PRO-V1-7b: closing the Render view, its panel or the page while a batch runs or a picture is not stored. */
export function BatchQuestion({ cameras, onStay, onLeave }: { cameras: number; onStay: () => void; onLeave: () => void }) {
  const { t } = useTranslation();
  return (
    <LeaveQuestion title={t('render.batch.leave.title')} stay={t('render.batch.leave.stay')} leave={t('render.batch.leave.leave')} onStay={onStay} onLeave={onLeave}>
      {t('render.batch.leave.body', { count: cameras })}
    </LeaveQuestion>
  );
}

function LeaveQuestion({ title, stay, leave, onStay, onLeave, children }: { title: string; stay: string; leave: string; onStay: () => void; onLeave: () => void; children: ReactNode }) {
  const ref = useFocusTrap<HTMLDivElement>(onStay);
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-ink-950/40 p-4">
      <div
        ref={ref}
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="leave-guard-title"
        aria-describedby="leave-guard-text"
        // The editor's own shortcuts (Delete, Ctrl+Z) stay behind the question.
        onKeyDown={(event) => event.stopPropagation()}
        className="w-full max-w-sm rounded-[20px] bg-ink-50 p-5 text-ink-950 shadow-xl"
      >
        <h2 id="leave-guard-title" className="text-lg font-semibold">{title}</h2>
        <p id="leave-guard-text" className="mt-2 text-sm text-ink-700">{children}</p>
        <div className="mt-4 flex flex-col gap-2">
          <Button onClick={onStay}>{stay}</Button>
          <Button variant="secondary" onClick={onLeave}>{leave}</Button>
        </div>
      </div>
    </div>
  );
}
