import { useQuery } from '@tanstack/react-query';
import { useCallback, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useLocation, useNavigate, useParams } from 'react-router';
import { isApiError } from '../api/client';
import { isEmbedded, postToHost } from '../embed/host';
import { PerfMeter } from '../embed/PerfMeter';
import { fetchModularByProduct, fetchModularBySlug } from './modular.api';
import { buildConfiguratorData, counterIds, restoreDraft } from './modular.logic';
import { ModularConfigurator, type PlaceRequest } from './ModularConfigurator';
import type { ConfiguratorInit } from './useModularConfigurator';

/** `/configure/:systemSlug` (web) and `/embed/configure/:systemSlug` (WebView): the standalone modular sofa configurator. */
export function ConfiguratorPage() {
  const { systemSlug } = useParams();
  return <ConfiguratorContent key={systemSlug} slug={systemSlug ?? ''} />;
}

function ConfiguratorContent({ slug }: { slug: string }) {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const location = useLocation();
  const search = useMemo(() => new URLSearchParams(location.search), [location.search]);
  useEffect(() => {
    const lng = search.get('lng');
    if (lng === 'tr' || lng === 'en') void i18n.changeLanguage(lng);
  }, [i18n, search]);

  const query = useQuery({
    queryKey: ['modular-configurator', slug],
    queryFn: ({ signal }) => fetchModularBySlug(slug, signal),
    retry: false,
  });
  const data = useMemo(() => (query.data ? buildConfiguratorData(query.data) : null), [query.data]);
  // A 404 is the flag off or a system that is not ACTIVE: a polite page, not an error. Any other failure is an error.
  const unavailable = (query.isError && isApiError(query.error) && query.error.statusCode === 404) || (query.isSuccess && data === null);
  const failed = query.isError && !unavailable;

  useEffect(() => {
    if ((failed || unavailable) && isEmbedded()) postToHost({ type: 'error', message: t(failed ? 'configurator.error' : 'configurator.unavailable.title') });
  }, [failed, unavailable, t]);

  // `?from=` names a product. When it is not one of this system's products, ask which ACTIVE system it belongs to: another
  // one is a redirect to its slug, none is an info notice. (A `?compose=` draft wins over `from`.)
  const from = search.get('from');
  const compose = search.get('compose');
  // MOD-8: `?finish=` (a series card's colour dot) is read once at mount and dropped from the URL right away (below), so a
  // reload does not fight a later colour choice. A `?from=` redirect needs no finish: `from` wins over it on the new slug.
  const [finish] = useState(() => search.get('finish'));
  const finishInUrl = search.has('finish');
  useEffect(() => {
    if (!finishInUrl) return;
    const rest = new URLSearchParams(location.search);
    rest.delete('finish');
    const next = rest.toString();
    void navigate({ pathname: location.pathname, search: next ? `?${next}` : '' }, { replace: true, state: location.state });
  }, [finishInUrl, location.pathname, location.search, location.state, navigate]);
  const foreign = !!data && !!from && !compose && ![...data.targets.values()].some((row) => row.product.id === from);
  const owner = useQuery({
    queryKey: ['modular-configurator-by-product', from],
    queryFn: ({ signal }) => fetchModularByProduct(from!, signal),
    enabled: foreign,
    retry: false,
  });
  const lookingUp = foreign && owner.isPending;
  const redirect = foreign && owner.isSuccess && owner.data.system.slug !== slug ? owner.data.system.slug : null;

  const init = useMemo((): ConfiguratorInit | null => {
    if (!data || lookingUp || redirect) return null;
    const ids = counterIds();
    if (!compose) return { from: foreign ? null : from, finish, ...(foreign ? { notice: { kind: 'info', code: 'from-unknown' } as const } : {}) };
    const restored = restoreDraft(data, compose, ids);
    if (!restored.ok) return { from, finish, notice: { kind: 'info', code: restored.reason } };
    return {
      draft: restored.comp,
      ...(restored.dropped || restored.fallbacks.length ? { notice: { kind: 'restored', dropped: restored.dropped, fallbacks: restored.fallbacks } as const } : {}),
    };
  }, [data, lookingUp, redirect, compose, from, finish, foreign]);

  const onReady = useCallback(() => {
    if (isEmbedded()) postToHost({ type: 'ready' });
  }, []);
  const systemName = data?.system.name;
  const systemKind = data?.system.kind;
  const onPlace = useCallback(
    ({ compose, productId }: PlaceRequest) => {
      const path = `/rooms?place=${encodeURIComponent(productId)}&compose=${encodeURIComponent(compose)}`;
      if (isEmbedded()) postToHost({ type: 'nav', path });
      // MOD-FIX-01 E: the room picker names the sofa (system) rather than the one module whose id `place` carries.
      // MOD-9c: and its kind, so a storage system reads "… raf sistemi".
      else void navigate(path, systemName ? { state: { composeName: systemName, composeKind: systemKind } } : undefined);
    },
    [navigate, systemName, systemKind],
  );

  const state = failed || unavailable ? 'error' : data ? 'ready' : 'loading';
  return (
    <main data-testid="configurator-page" data-state={state} className="fixed inset-0 bg-[#f2f3ef] text-ink-950">
      {redirect ? (
        <Navigate to={`${location.pathname.startsWith('/embed/') ? '/embed/configure/' : '/configure/'}${encodeURIComponent(redirect)}${location.search}`} replace />
      ) : unavailable ? (
        <div role="status" data-testid="configurator-unavailable" className="grid h-full place-content-center justify-items-center gap-2 p-6 text-center">
          <h1 className="text-lg font-semibold">{t('configurator.unavailable.title')}</h1>
          <p className="max-w-sm text-sm text-ink-700">{t('configurator.unavailable.body')}</p>
          {!isEmbedded() && (
            <Link to="/" className="mt-2 inline-flex min-h-11 items-center text-accent-600 underline">
              {t('configurator.unavailable.home')}
            </Link>
          )}
        </div>
      ) : failed ? (
        <div role="alert" data-testid="configurator-error" className="grid h-full place-items-center p-6 text-center">
          {t('configurator.error')}
        </div>
      ) : data && init ? (
        <ModularConfigurator data={data} init={init} onPlace={onPlace} onReady={onReady} />
      ) : (
        <p role="status" className="p-6 text-center">
          {t('configurator.loading')}
        </p>
      )}
      {search.get('perf') === '1' && <PerfMeter />}
    </main>
  );
}
