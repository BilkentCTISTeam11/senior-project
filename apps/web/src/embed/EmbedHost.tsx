/**
 * Wraps the editor route (M0-05). Not embedded: renders the editor unchanged, beside the guard that saves before a link leaves it
 * (GENEL-15; a router takes one blocker, and the embedded page has its own). Embedded in the mobile
 * app: every navigation away from /editor/* is blocked and handed to the host as a `nav` message, the
 * editor's save state is mirrored to the host, and the host's back button closes panels first.
 * Reads the editor store only through selectors / getState(); the editor itself is not modified.
 */
import { useIsMutating } from '@tanstack/react-query';
import { type ReactNode, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useBlocker, useLocation } from 'react-router';
import { usePrincipal } from '../auth/auth.store';
import { useEditorStore } from '../editor/editor.store';
import { LeaveGuard } from '../editor/LeaveGuard';
import { isEmbedded, onHostMessage, postToHost } from './host';
import { receivePlacePending } from './placePending';
import { PerfMeter } from './PerfMeter';

const STATE_THROTTLE_MS = 250;

export function EmbedHost({ children }: { children: ReactNode }) {
  const { search } = useLocation();
  const perf = new URLSearchParams(search).get('perf') === '1';
  return (
    <>
      {isEmbedded() ? <EmbeddedEditor>{children}</EmbeddedEditor> : <>{children}<LeaveGuard /></>}
      {perf && <PerfMeter />}
    </>
  );
}

/** The design save is the only mutation whose variables carry `baseVersion` (editor.api.ts useSaveDesign). */
const isSaveMutation = (variables: unknown): boolean =>
  typeof variables === 'object' &&
  variables !== null &&
  typeof (variables as { baseVersion?: unknown }).baseVersion === 'number';

function EmbeddedEditor({ children }: { children: ReactNode }) {
  const { t } = useTranslation();
  const principal = usePrincipal();

  // Leaving the editor is the host's job: block, report, stay.
  const blocker = useBlocker(({ nextLocation }) => !nextLocation.pathname.startsWith('/editor/'));
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    const next = blocker.location;
    postToHost({
      type: 'nav',
      path: next.pathname + next.search,
      ...(next.state != null ? { state: next.state as unknown } : {}),
    });
    blocker.reset();
  }, [blocker]);

  // Save state → host (throttled; trailing update always sent).
  const dirty = useEditorStore((s) => s.dirty);
  const version = useEditorStore((s) => s.version);
  const saving = useIsMutating({ predicate: (m) => isSaveMutation(m.state.variables) }) > 0;
  const lastSentAt = useRef(0);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  useEffect(() => {
    const send = () => {
      timer.current = null;
      lastSentAt.current = Date.now();
      postToHost({ type: 'editor/state', dirty, saving, version });
    };
    if (timer.current) clearTimeout(timer.current);
    const wait = STATE_THROTTLE_MS - (Date.now() - lastSentAt.current);
    if (wait <= 0) send();
    else timer.current = setTimeout(send, wait);
    return () => {
      if (timer.current) clearTimeout(timer.current);
    };
  }, [dirty, saving, version]);

  // Host back button: leave presentation mode, close what is open, then leave.
  useEffect(
    () =>
      onHostMessage((message) => {
        if (message.type !== 'host/back') return;
        const store = useEditorStore.getState();
        // S1-02: presentation mode hides every menu and sheet; back leaves the mode first (the chrome comes back as it was).
        if (store.presenting) {
          store.exitPresentation();
        } else if (document.querySelector('[role="menu"], [data-editor-menu-open]')) {
          // Dropdown menus and the editor disclosure close on Escape dispatched to window.
          window.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
        } else if (store.sheet) {
          store.openSheet(null);
        } else if (store.cameraMode === 'WALKTHROUGH') {
          store.exitWalkthrough();
        } else {
          postToHost({ type: 'nav', path: '/rooms' });
        }
      }),
    [],
  );

  // M9-1f part 2: the host's one-shot hand-off arrives right after `ready`, before the design is loaded; queue it for the editor.
  useEffect(() => onHostMessage((message) => { if (message.type === 'placePending') receivePlacePending(message); }), []);

  // Script errors are worth seeing in the app's log during the spike.
  useEffect(() => {
    let sent = 0;
    const report = (message: string) => {
      if (sent++ < 5) postToHost({ type: 'error', message: message.slice(0, 500) });
    };
    const onError = (e: ErrorEvent) => report(e.message);
    const onRejection = (e: PromiseRejectionEvent) => report(String(e.reason));
    window.addEventListener('error', onError);
    window.addEventListener('unhandledrejection', onRejection);
    return () => {
      window.removeEventListener('error', onError);
      window.removeEventListener('unhandledrejection', onRejection);
    };
  }, []);

  const readySent = useRef(false);
  useEffect(() => {
    if (readySent.current) return;
    readySent.current = true;
    postToHost({ type: 'ready' });
  }, []);

  // The token arrives from the host (injected, or by message after `ready` in the iframe case).
  if (!principal) return <div className="p-6 text-ink-500">{t('common.loading')}</div>;
  return <>{children}</>;
}
