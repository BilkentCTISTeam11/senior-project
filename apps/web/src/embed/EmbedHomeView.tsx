import { lazy, Suspense, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useBlocker, useParams } from 'react-router';
import { usePrincipal } from '../auth/auth.store';
import { defaultPlanLevel } from '@keyif/scene-engine';
import { isApiError } from '../api/client';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Tabs } from '../components/ui/Tabs';
import { DollhouseBoundary } from '../rooms/DollhouseBoundary';
import { useHome } from '../rooms/homes.api';
import { isEmbedded, onHostMessage, postToHost } from './host';

const HomeDollhouse = lazy(() => import('../rooms/HomeDollhouse'));
const TABS = 'embed-home-levels';

/**
 * The 3D home in the native app's WebView (P3-3c3a): the dollhouse full screen, a level switch, and
 * `homeRoom/selected` to the host on a room tap (the app owns the action list). Not EmbedHost: no editor.
 */
export function EmbedHomeView() {
  const { id } = useParams();
  // Outside the app's WebView this page has no host: send the browser to the normal home page.
  return isEmbedded() ? <EmbeddedHome id={id} /> : <Navigate to={`/homes/${id ?? ''}`} replace />;
}

function EmbeddedHome({ id }: { id: string | undefined }) {
  const { t } = useTranslation();
  const principal = usePrincipal();
  const query = useHome(id, Boolean(principal));
  const home = query.data;
  const [picked, setPicked] = useState<string | null>(null);
  const [selected, setSelected] = useState<string | null>(null);
  const sentReady = useRef(false);
  const authenticated = useRef(false);
  const sentLogin = useRef(false);

  // The page only ever shows this home: any other navigation is handed to the host instead.
  const blocker = useBlocker(true);
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    postToHost({ type: 'nav', path: blocker.location.pathname + blocker.location.search });
    blocker.reset();
  }, [blocker]);

  // Like EmbeddedPanel: no principal yet means wait for the host's token; losing it (or a 401) sends the app to sign-in.
  const unauthorized = isApiError(query.error) && query.error.statusCode === 401;
  useEffect(() => {
    if (principal) authenticated.current = true;
    else if (authenticated.current) {
      authenticated.current = false;
      postToHost({ type: 'nav', path: '/login' });
    }
  }, [principal]);
  useEffect(() => {
    if (!unauthorized || sentLogin.current) return;
    sentLogin.current = true;
    postToHost({ type: 'nav', path: '/login' });
  }, [unauthorized]);

  // No in-page history: Back always asks the host to close the screen.
  useEffect(() => onHostMessage((message) => {
    if (message.type === 'host/back') postToHost({ type: 'nav', path: '/' });
  }), []);

  useEffect(() => {
    if (sentReady.current) return;
    sentReady.current = true;
    postToHost({ type: 'ready' });
  }, []);

  const levels = useMemo(() => [...(home?.levels ?? [])].sort((a, b) => a.sortOrder - b.sortOrder), [home?.levels]);
  const levelId = home && (picked && home.levels.some((l) => l.id === picked) ? picked : (defaultPlanLevel(home) ?? levels[0]?.id ?? null));

  if (!principal || unauthorized || query.isPending) return <p role="status" className="p-6 text-ink-500">{t('common.loading')}</p>;
  if (home && !levelId) {
    return <p className="p-4 text-sm text-ink-500">{t('homes.dollhouse.empty')}</p>;
  }
  if (!home || !levelId) {
    const gone = isApiError(query.error) && (query.error.statusCode === 404 || query.error.statusCode === 403);
    return (
      <div className="p-4">
        {gone ? <Alert tone="danger">{t('homes.notFound')}</Alert> : (
          <Alert tone="danger">
            <div className="flex items-center justify-between gap-3">
              <span>{t('common.error')}</span>
              <Button size="sm" variant="secondary" onClick={() => void query.refetch()}>{t('common.retry')}</Button>
            </div>
          </Alert>
        )}
      </div>
    );
  }

  return (
    <main className="flex h-dvh flex-col gap-3 bg-ink-50 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-[max(0.75rem,env(safe-area-inset-top))]">
      {levels.length >= 2 ? (
        <Tabs
          tabs={levels.map((l) => ({ id: l.id, label: l.name }))}
          value={levelId}
          onChange={setPicked}
          label={t('homes.plan.levels')}
          idPrefix={TABS}
        />
      ) : null}
      <div className="min-h-0 flex-1">
        <DollhouseBoundary>
          <Suspense fallback={<p role="status" className="p-6 text-ink-500">{t('common.loading')}</p>}>
            <HomeDollhouse
              fill
              home={home}
              levelId={levelId}
              selectedSpaceId={selected}
              onSelect={(spaceId) => { setSelected(spaceId); postToHost({ type: 'homeRoom/selected', spaceId }); }}
            />
          </Suspense>
        </DollhouseBoundary>
      </div>
    </main>
  );
}
