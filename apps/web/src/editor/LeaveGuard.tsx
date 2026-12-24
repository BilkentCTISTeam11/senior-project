import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useBlocker } from 'react-router';
import { useAuthStore } from '../auth/auth.store';
import { Button } from '../components/ui/Button';
import { flushBeforeSwitch } from './designSwitch';
import { useEditorStore } from './editor.store';

/** A save that has no answer by then (offline: it waits for the network) must not hold the person on the page. */
const SAVE_WAIT_MS = 5000;

/**
 * GENEL-15: leaving the editor inside the web app with unsaved work. Closing the tab warns by itself and the phone app asks on its own
 * (`EmbedHost`), but a link or the back button simply left, and the work went with the next design or the closed tab. The design is
 * saved first; only when that fails the person is asked. The trip to the plans page after a refused quota is left alone: it is
 * the editor's own step, and the work is still there on the way back.
 */
export function LeaveGuard() {
  const { t } = useTranslation();
  const [reason, setReason] = useState<string | null>(null);
  const stay = useRef<HTMLButtonElement>(null);
  const blocker = useBlocker(({ currentLocation, nextLocation }) => {
    const { dirty, readOnly } = useEditorStore.getState();
    const quota = (nextLocation.state as { reason?: unknown } | null)?.reason === 'quota';
    // A session that ended goes to the sign-in page; nothing can be saved any more.
    const signedIn = useAuthStore.getState().principal !== null;
    return dirty && !readOnly && !quota && signedIn && nextLocation.pathname !== currentLocation.pathname;
  });
  const blockerRef = useRef(blocker);
  useEffect(() => {
    blockerRef.current = blocker;
  });
  const blocked = blocker.state === 'blocked';
  useEffect(() => {
    if (!blocked) return;
    let active = true;
    const { designId } = useEditorStore.getState();
    const late = new Promise<{ ok: false; message: string }>((resolve) =>
      setTimeout(() => resolve({ ok: false, message: t('editor.leaveGuard.noAnswer') }), SAVE_WAIT_MS));
    void Promise.race([flushBeforeSwitch(designId ?? ''), late]).then((result) => {
      if (!active) return;
      if (result.ok) blockerRef.current.proceed?.();
      else setReason(result.message);
    });
    return () => {
      active = false;
      setReason(null);
    };
    // One save per attempt to leave.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [blocked]);
  useEffect(() => {
    if (reason) stay.current?.focus();
  }, [reason]);
  if (!blocked || !reason) return null;
  return (
    <div className="fixed inset-0 z-[60] flex items-center justify-center bg-ink-950/40 p-4">
      <div
        role="alertdialog"
        aria-modal="true"
        aria-labelledby="leave-guard-title"
        aria-describedby="leave-guard-text"
        onKeyDown={(event) => {
          event.stopPropagation();
          if (event.key === 'Escape') blocker.reset?.();
        }}
        className="w-full max-w-sm rounded-[20px] bg-ink-50 p-5 shadow-xl"
      >
        <h2 id="leave-guard-title" className="text-lg font-semibold">{t('editor.leaveGuard.title')}</h2>
        <p id="leave-guard-text" className="mt-2 text-sm text-ink-700">{reason} {t('editor.leaveGuard.body')}</p>
        <div className="mt-4 flex flex-col gap-2">
          <Button ref={stay} onClick={() => blocker.reset?.()}>{t('editor.leaveGuard.stay')}</Button>
          <Button variant="secondary" onClick={() => blocker.proceed?.()}>{t('editor.leaveGuard.leave')}</Button>
        </div>
      </div>
    </div>
  );
}
