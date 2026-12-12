import { type ApiPaths } from '@keyif/api-client';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, isApiError, type RequestOptions } from '../api/client';
import { Button } from '../components/ui/Button';
import { formatTry } from './buyer-commerce';

type Endpoint = ApiPaths['/api/v1/vendor/commerce/orders/{orderId}/claims/{claimId}/proposal'];
type Proposal = Endpoint['get']['responses'][200]['content']['application/json'];
type Receipt = Endpoint['post']['responses'][201]['content']['application/json'];
type Input = Endpoint['post']['requestBody']['content']['application/json'];
type Scope = NonNullable<RequestOptions['principalScope']>;

function parseAmount(value: string) {
  const match = /^(\d{1,17})(?:[.,](\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const [, whole, fraction = ''] = match;
  return BigInt(whole! + fraction.padEnd(2, '0'));
}

export function ClaimRefundProposal({ path, id, vendorId, revision, sellerApproved }: Scope & { path: string; revision: number; sellerApproved: boolean }) {
  const { t, i18n } = useTranslation();
  const client = useQueryClient();
  const principalScope = { id, vendorId };
  const queryKey = ['claim-refund-proposal', id, vendorId, path, revision];
  const result = useQuery({
    queryKey, queryFn: ({ signal }) => api<Proposal>(path, { signal, cache: 'no-store', principalScope }),
    retry: false, gcTime: 0, refetchOnWindowFocus: 'always',
  });
  const [kind, setKind] = useState<Input['kind'] | ''>('');
  const [partial, setPartial] = useState('');
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const request = useRef<AbortController | null>(null);
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const denied = isApiError(result.error) && [401, 403, 404].includes(result.error.statusCode);
  const data = denied ? undefined : result.data;
  const { proposal, canPropose, limitMinor } = data ?? {};
  const partialMinor = kind === 'PARTIAL' ? parseAmount(partial) : null;
  const valid = kind === 'FULL' || (kind === 'PARTIAL' && partialMinor !== null && partialMinor > 0n && !!limitMinor && partialMinor < BigInt(limitMinor));
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!sellerApproved || !canPropose || !limitMinor || !valid || request.current) return;
    const body: Input = kind === 'FULL' ? { kind, limitMinor } : { kind: 'PARTIAL', limitMinor, amountMinor: partialMinor!.toString() };
    const fingerprint = JSON.stringify(body);
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = { fingerprint, key: crypto.randomUUID() };
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setSaveError(false);
    try {
      const saved = await api<Receipt>(path, {
        method: 'POST', body, headers: { 'Idempotency-Key': attempt.current.key }, signal: controller.signal, cache: 'no-store', principalScope,
      });
      if (!controller.signal.aborted) {
        await client.cancelQueries({ queryKey, exact: true });
        if (!controller.signal.aborted) client.setQueryData<Proposal>(queryKey, { proposal: saved, canPropose: false, limitMinor: null });
      }
    } catch {
      if (!controller.signal.aborted) {
        const recovery = await result.refetch();
        if (!controller.signal.aborted) setSaveError(recovery.isError || !recovery.data?.proposal);
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  if (proposal) return <section className="space-y-1" aria-label={t('commerce.claim.proposal.title')}>
    <p className="text-sm font-semibold">{t('commerce.claim.proposal.title')}</p>
    <p role="status" className="text-sm">{t('commerce.claim.proposal.saved', {
      kind: t(`commerce.claim.proposal.kinds.${proposal.kind}`), amount: formatTry(BigInt(proposal.amountMinor), i18n.language),
    })}</p>
  </section>;
  return <>
    {result.isError && <p role="alert" className="text-sm">{t('commerce.claim.proposal.readError')}</p>}
    {sellerApproved && canPropose && limitMinor && <form className="space-y-2" onSubmit={(event) => void submit(event)}>
      <p className="text-sm font-semibold">{t('commerce.claim.proposal.title')}</p>
      <p className="text-sm">{t('commerce.claim.proposal.limit', { amount: formatTry(BigInt(limitMinor), i18n.language) })}</p>
      <label className="block space-y-1 text-sm">
        <span className="block">{t('commerce.claim.proposal.kind')}</span>
        <select className="min-h-11 w-full rounded-lg border border-ink-200 bg-white px-3 sm:max-w-xs" value={kind}
          required disabled={busy} onChange={(event) => { setKind(event.target.value as Input['kind'] | ''); setSaveError(false); }}>
          <option value="">{t('commerce.claim.proposal.choose')}</option>
          <option value="FULL">{t('commerce.claim.proposal.kinds.FULL')}</option>
          {BigInt(limitMinor) > 1n && <option value="PARTIAL">{t('commerce.claim.proposal.kinds.PARTIAL')}</option>}
        </select>
      </label>
      {kind === 'PARTIAL' && <label className="block space-y-1 text-sm">
        <span className="block">{t('commerce.claim.proposal.partial')}</span>
        <input className="min-h-11 w-full rounded-lg border border-ink-200 bg-white px-3 sm:max-w-xs" value={partial} inputMode="decimal"
          maxLength={20} required disabled={busy} aria-invalid={partial.length > 0 && !valid}
          onChange={(event) => { setPartial(event.target.value); setSaveError(false); }} />
      </label>}
      <Button type="submit" size="sm" loading={busy} disabled={!valid}>{t('commerce.claim.proposal.submit')}</Button>
    </form>}
    {saveError && <p role="alert" className="text-sm">{t('commerce.claim.proposal.saveError')}</p>}
  </>;
}
