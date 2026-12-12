import { type ApiPaths } from '@keyif/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, isApiError, type RequestOptions } from '../api/client';
import { Button } from '../components/ui/Button';

type Endpoint = ApiPaths['/api/v1/vendor/commerce/orders/{orderId}/claims/{claimId}/inspection'];
type Inspection = Endpoint['get']['responses'][200]['content']['application/json'];
type Receipt = Endpoint['post']['responses'][201]['content']['application/json'];
type Outcome = Receipt['outcome'];
type Scope = NonNullable<RequestOptions['principalScope']>;
const outcomes = ['NO_VISIBLE_ISSUE', 'DAMAGED', 'INCOMPLETE'] as const satisfies readonly Outcome[];

export function claimInspectionQueryKey(path: string, { id, vendorId }: Scope) {
  return ['claim-inspection', id, vendorId, path] as const;
}

export function useClaimInspection(path: string, { id, vendorId }: Scope) {
  const principalScope = { id, vendorId };
  const query = useQuery({
    queryKey: claimInspectionQueryKey(path, principalScope),
    queryFn: ({ signal }) => api<Inspection>(path, { signal, cache: 'no-store', principalScope }),
    retry: false, gcTime: 0, refetchOnWindowFocus: 'always',
  });
  const denied = isApiError(query.error) && [401, 403, 404].includes(query.error.statusCode);
  return { query, data: denied ? undefined : query.data, denied };
}

export function ClaimInspection({ path, id, vendorId, result }: Scope & { path: string; result: ReturnType<typeof useClaimInspection> }) {
  const { t } = useTranslation();
  const client = useQueryClient();
  const principalScope = { id, vendorId };
  const queryKey = claimInspectionQueryKey(path, principalScope);
  const { query, data } = result;
  const [outcome, setOutcome] = useState<Outcome | ''>('');
  const [received, setReceived] = useState(false);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const request = useRef<AbortController | null>(null);
  const attempt = useRef<{ outcome: Outcome; key: string } | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!vendorId || !data?.canRecord || request.current || !received || !outcome) return;
    if (attempt.current?.outcome !== outcome) attempt.current = { outcome, key: crypto.randomUUID() };
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setSaveError(false);
    try {
      const inspection = await api<Receipt>(path, {
        method: 'POST', body: { outcome, received }, headers: { 'Idempotency-Key': attempt.current.key },
        cache: 'no-store', signal: controller.signal, principalScope,
      });
      if (!controller.signal.aborted) {
        await client.cancelQueries({ queryKey, exact: true });
        if (!controller.signal.aborted) client.setQueryData<Inspection>(queryKey, { inspection, canRecord: false });
      }
    } catch {
      if (!controller.signal.aborted) {
        const recovery = await query.refetch();
        if (!controller.signal.aborted) setSaveError(recovery.isError || !recovery.data?.inspection);
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  if (data?.inspection) return <section className="space-y-1" aria-label={t('commerce.claim.inspection.heading')}>
    <p className="text-sm font-semibold">{t('commerce.claim.inspection.heading')}</p>
    <p role="status" className="text-sm">{t('commerce.claim.inspection.saved', {
      outcome: t(`commerce.claim.inspection.outcomes.${data.inspection.outcome}`),
    })}</p>
  </section>;
  return <>
    {query.isError && <p role="alert" className="text-sm">{t('commerce.claim.inspection.readError')}</p>}
    {vendorId && data?.canRecord && <form className="space-y-2" onSubmit={(event) => void submit(event)}>
      <p className="text-sm font-semibold">{t('commerce.claim.inspection.heading')}</p>
      <label className="flex min-h-11 items-center gap-2 text-sm">
        <input type="checkbox" checked={received} disabled={busy} required onChange={(event) => setReceived(event.target.checked)} />
        {t('commerce.claim.inspection.received')}
      </label>
      <label className="block space-y-1 text-sm">
        <span className="block">{t('commerce.claim.inspection.outcome')}</span>
        <select className="min-h-11 w-full rounded-lg border border-ink-200 bg-white px-3 sm:max-w-xs" value={outcome}
          disabled={busy} required onChange={(event) => { setOutcome(event.target.value as Outcome | ''); setSaveError(false); }}>
          <option value="">{t('commerce.claim.inspection.choose')}</option>
          {outcomes.map((option) => <option key={option} value={option}>{t(`commerce.claim.inspection.outcomes.${option}`)}</option>)}
        </select>
      </label>
      <Button type="submit" size="sm" loading={busy} disabled={!received || !outcome}>{t('commerce.claim.inspection.submit')}</Button>
    </form>}
    {saveError && <p role="alert" className="text-sm">{t('commerce.claim.inspection.saveError')}</p>}
  </>;
}
