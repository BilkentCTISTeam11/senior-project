import { type ReactNode, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { useBlocker, useLocation, useNavigate, useNavigationType } from 'react-router';
import { usePrincipal } from '../auth/auth.store';
import { isEmbedded, onHostMessage, postToHost } from './host';

export function EmbedPanel({ prefix, children }: { prefix: '/vendor' | '/admin'; children: ReactNode }) {
  return isEmbedded() ? <EmbeddedPanel prefix={prefix}>{children}</EmbeddedPanel> : children;
}

/** Undefined delegates non-embedded failures to React Router's existing default error UI. */
export function panelErrorElement() {
  return isEmbedded() ? <EmbeddedPanelError /> : undefined;
}

function EmbeddedPanelError() {
  const { t } = useTranslation();
  useEffect(() => { postToHost({ type: 'nav', path: '/' }); }, []);
  return <p role="status">{t('common.loading')}</p>;
}

function EmbeddedPanel({ prefix, children }: { prefix: '/vendor' | '/admin'; children: ReactNode }) {
  const { t } = useTranslation();
  const principal = usePrincipal();
  const location = useLocation();
  const navigationType = useNavigationType();
  const navigate = useNavigate();
  const history = useRef<string[]>([]);
  const index = useRef(0);
  const authenticated = useRef(false);
  const sentReady = useRef(false);
  const blocker = useBlocker(({ nextLocation }) =>
    nextLocation.pathname.replace(/\/+$/, '') === '/vendor/settings/password' ||
    nextLocation.pathname.replace(/\/+$/, '') === '/admin/account/password' ||
    (nextLocation.pathname !== prefix && !nextLocation.pathname.startsWith(`${prefix}/`)));

  // Track only entries visited during this panel's lifetime, never the host or pre-load history.
  useEffect(() => {
    const entries = history.current;
    if (entries[index.current] === location.key) return;
    // Acknowledge successful in-panel history changes to the host's Back watchdog (SPA has no load event).
    if (entries.length) postToHost({ type: 'nav', path: location.pathname + location.search + location.hash });
    const previous = entries.indexOf(location.key);
    if (navigationType === 'POP' && previous >= 0) index.current = previous;
    else if (navigationType === 'PUSH' && entries.length) {
      entries.splice(index.current + 1, entries.length, location.key);
      index.current += 1;
    } else entries[index.current] = location.key;
  }, [location.key, location.pathname, location.search, location.hash, navigationType]);

  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    postToHost({ type: 'nav', path: blocker.location.pathname + blocker.location.search });
    blocker.reset();
  }, [blocker]);

  useEffect(() => {
    if (principal) authenticated.current = true;
    else if (authenticated.current) {
      authenticated.current = false;
      postToHost({ type: 'nav', path: '/login' });
    }
  }, [principal]);

  useEffect(() => onHostMessage((message) => {
    if (message.type !== 'host/back') return;
    if (index.current > 0) void navigate(-1);
    else postToHost({ type: 'nav', path: '/' });
  }), [navigate]);

  useEffect(() => {
    if (sentReady.current) return;
    sentReady.current = true;
    postToHost({ type: 'ready' });
  }, []);

  return principal ? children : <p role="status" className="p-6 text-ink-500">{t('common.loading')}</p>;
}
