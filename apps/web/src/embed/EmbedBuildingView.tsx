import { lazy, Suspense, useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import { Navigate, useBlocker, useLocation, useParams } from 'react-router';
import { usePrincipal } from '../auth/auth.store';
import { isApiError } from '../api/client';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { BuildingExteriorHost } from '../buildings/BuildingExteriorHost';
import { useBuilding } from '../buildings/buildings.api';
import { DollhouseBoundary } from '../rooms/DollhouseBoundary';
import { exteriorSkinWanted } from '../rooms/exteriorFlag';
import { isEmbedded, onHostMessage, postToHost } from './host';

// The same lazy chunk the building page loads, so three.js stays out of this route's entry chunk.
const BuildingView3D = lazy(() => import('../buildings/BuildingView3D'));

/** A home page of the web app (`/homes/:id`); the one navigation of the building view that is not "leave the page". */
const HOME_PATH = /^\/homes\/([A-Za-z0-9_-]{1,64})\/?$/;

/**
 * P3-8a Rev 3 R3-8: the 3D building view in the native app's WebView (`/embed/building/:id`), read-only. It is the web view of R3-6
 * (`BuildingView3D`: levels, picking, the unit card) with the host bridge of `EmbedHomeView` around it and nothing else: no tabs, plan,
 * schedule, CSV, layout, deed or `bbNo` field, no `useHome`, no `share/image`. "Evi aç" on the unit card is a navigation to `/homes/:id`
 * inside that view; here it is turned into `buildingUnit/open { homeId }` for the host, because the WebView must not leave the building
 * and the plain `nav` message cannot open a home (the host closes the screen for a path outside its scope).
 * `?perf=1` reaches the view's own gate instrumentation (continuous rendering, the fps meter) untouched.
 */
export function EmbedBuildingView() {
  const { id } = useParams();
  // Outside the app's WebView this page has no host: send the browser to the normal building page.
  return isEmbedded() ? <EmbeddedBuilding id={id} /> : <Navigate to={`/buildings/${id ?? ''}`} replace />;
}

function EmbeddedBuilding({ id }: { id: string | undefined }) {
  const { t } = useTranslation();
  const principal = usePrincipal();
  const sentReady = useRef(false);
  const authenticated = useRef(false);
  const sentLogin = useRef(false);

  // The page only ever shows this building: "Evi aç" becomes `buildingUnit/open`, any other navigation is handed to the host as `nav`.
  const blocker = useBlocker(true);
  useEffect(() => {
    if (blocker.state !== 'blocked') return;
    const home = HOME_PATH.exec(blocker.location.pathname);
    if (home) postToHost({ type: 'buildingUnit/open', homeId: home[1]! });
    else postToHost({ type: 'nav', path: blocker.location.pathname + blocker.location.search });
    blocker.reset();
  }, [blocker]);

  // Like EmbedHomeView: no principal yet means wait for the host's token (nothing is requested before it); losing it, or a 401, sends the app to sign-in.
  useEffect(() => {
    if (principal) authenticated.current = true;
    else if (authenticated.current) {
      authenticated.current = false;
      postToHost({ type: 'nav', path: '/login' });
    }
  }, [principal]);
  const onUnauthorized = () => {
    if (sentLogin.current) return;
    sentLogin.current = true;
    postToHost({ type: 'nav', path: '/login' });
  };

  // No in-page history: Back asks the host to close the screen.
  useEffect(() => onHostMessage((message) => {
    if (message.type === 'host/back') postToHost({ type: 'nav', path: '/' });
  }), []);
  useEffect(() => {
    if (sentReady.current) return;
    sentReady.current = true;
    postToHost({ type: 'ready' });
  }, []);

  if (!principal) return <p role="status" className="p-6 text-ink-500">{t('common.loading')}</p>;
  return <BuildingBody id={id} onUnauthorized={onUnauthorized} />;
}

/** Mounted only with a principal, so the building is never requested without the host's token. */
function BuildingBody({ id, onUnauthorized }: { id: string | undefined; onUnauthorized: () => void }) {
  const { t } = useTranslation();
  const query = useBuilding(id);
  const wantExterior = exteriorSkinWanted(useLocation().search); // P3-8e S6: `?exterior=1`, default off; off = no /health read, no facade request
  const unauthorized = isApiError(query.error) && query.error.statusCode === 401;
  useEffect(() => {
    if (unauthorized) onUnauthorized();
  }, [unauthorized, onUnauthorized]);

  if (query.isPending || unauthorized) return <p role="status" className="p-6 text-ink-500">{t('common.loading')}</p>;
  const detail = query.data;
  if (!detail) {
    const gone = isApiError(query.error) && (query.error.statusCode === 404 || query.error.statusCode === 403);
    return (
      <div className="p-4">
        {gone ? <Alert tone="danger">{t('buildings.errors.NOT_FOUND')}</Alert> : (
          <Alert tone="danger">
            <div className="flex items-center justify-between gap-3">
              <span>{t('buildings.loadFailed')}</span>
              <Button size="sm" variant="secondary" loading={query.isFetching} onClick={() => void query.refetch()}>{t('buildings.retry')}</Button>
            </div>
          </Alert>
        )}
      </div>
    );
  }
  // Only the levels (names) and the north angle are read from the detail; its schedule and unit fields are never shown.
  return (
    <main className="h-dvh overflow-y-auto bg-ink-50 px-3 pb-[max(0.75rem,env(safe-area-inset-bottom))] pt-[max(0.75rem,env(safe-area-inset-top))]" data-testid="embed-building">
      <DollhouseBoundary>
        <Suspense fallback={<p role="status" className="p-6 text-ink-500">{t('common.loading')}</p>}>
          {wantExterior ? (
            // Read-only exterior: the host gives the model, the card is left out (`card={false}`).
            <BuildingExteriorHost id={detail.building.id} detail={detail} visible card={false}>
              {(scene) => <BuildingView3D buildingId={detail.building.id} levels={detail.levels} northAngle={detail.building.northAngle} onUnauthorized={onUnauthorized} {...(scene ? { exterior: scene } : {})} />}
            </BuildingExteriorHost>
          ) : (
            <BuildingView3D buildingId={detail.building.id} levels={detail.levels} northAngle={detail.building.northAngle} onUnauthorized={onUnauthorized} />
          )}
        </Suspense>
      </DollhouseBoundary>
    </main>
  );
}
