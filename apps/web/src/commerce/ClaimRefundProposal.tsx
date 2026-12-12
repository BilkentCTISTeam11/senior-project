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
type ResponseEndpoint = ApiPaths['/api/v1/commerce/orders/{orderId}/claims/{claimId}/proposal/response']['post'];
type ResponseInput = ResponseEndpoint['requestBody']['content']['application/json'];
type ResponseReceipt = ResponseEndpoint['responses'][201]['content']['application/json'];
type Decision = ResponseInput['decision'];
type Scope = NonNullable<RequestOptions['principalScope']>;
const disputeGuidanceUrl = 'https://ticaret.gov.tr/tuketici/tuketici-hakem-heyetleri/tuketici-hakem-heyetlerine-iliskin-bilgilendirme-metni';
const readOnly = { canPropose: false, canAccept: false, canDecline: false, limitMinor: null };

function parseAmount(value: string) {
  const match = /^(\d{1,17})(?:[.,](\d{1,2}))?$/.exec(value.trim());
  if (!match) return null;
  const [, whole, fraction = ''] = match;
  return BigInt(whole! + fraction.padEnd(2, '0'));
}

export function ClaimRefundProposal({ path, id, vendorId, revision, sellerApproved, refundVerified }: Scope & {
  path: string; revision: number; sellerApproved: boolean; refundVerified: boolean;
}) {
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
  const [decision, setDecision] = useState<Decision | null>(null);
  const [busy, setBusy] = useState(false);
  const [saveError, setSaveError] = useState(false);
  const request = useRef<AbortController | null>(null);
  const attempt = useRef<{ fingerprint: string; key: string } | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  const denied = isApiError(result.error) && [401, 403, 404].includes(result.error.statusCode);
  const data = denied ? undefined : result.data;
  const { proposal, response, canPropose, limitMinor, canAccept, canDecline } = data ?? {};
  const canConfirm = decision === 'ACCEPTED' ? canAccept : decision === 'DECLINED' && canDecline;
  const partialMinor = kind === 'PARTIAL' ? parseAmount(partial) : null;
  const valid = kind === 'FULL' || (kind === 'PARTIAL' && partialMinor !== null && partialMinor > 0n && !!limitMinor && partialMinor < BigInt(limitMinor));

  async function save<T>(endpoint: string, body: Input | ResponseInput, savedData: (saved: T) => Proposal, hasReceipt: (record: Proposal) => boolean) {
    if (request.current) return;
    const fingerprint = JSON.stringify(body);
    if (attempt.current?.fingerprint !== fingerprint) attempt.current = { fingerprint, key: crypto.randomUUID() };
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setSaveError(false);
    try {
      const saved = await api<T>(endpoint, {
        method: 'POST', body, headers: { 'Idempotency-Key': attempt.current.key }, signal: controller.signal, cache: 'no-store', principalScope,
      });
      if (!controller.signal.aborted) {
        await client.cancelQueries({ queryKey, exact: true });
        if (!controller.signal.aborted) client.setQueryData<Proposal>(queryKey, savedData(saved));
      }
    } catch {
      if (!controller.signal.aborted) {
        const recovery = await result.refetch();
        if (!controller.signal.aborted) setSaveError(recovery.isError || !recovery.data || !hasReceipt(recovery.data));
      }
    } finally {
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!sellerApproved || !canPropose || !limitMinor || !valid) return;
    const body: Input = kind === 'FULL' ? { kind, limitMinor } : { kind: 'PARTIAL', limitMinor, amountMinor: partialMinor!.toString() };
    void save<Receipt>(path, body, (saved) => ({ ...readOnly, proposal: saved, response: null }), (record) => Boolean(record.proposal));
  }

  function respond(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (vendorId || !proposal || response || !decision || !canConfirm) return;
    void save<ResponseReceipt>(`${path}/response`, { decision, kind: proposal.kind, amountMinor: proposal.amountMinor },
      (saved) => ({ ...readOnly, proposal, response: saved }), (record) => Boolean(record.response));
  }

  if (proposal) {
    const terms = { kind: t(`commerce.claim.proposal.kinds.${proposal.kind}`), amount: formatTry(BigInt(proposal.amountMinor), i18n.language) };
    return <section className="space-y-2" aria-label={t('commerce.claim.proposal.title')}>
      <p className="text-sm font-semibold">{t('commerce.claim.proposal.title')}</p>
      <p className="text-sm">{t('commerce.claim.proposal.saved', terms)}</p>
      {response && <p role="status" className="text-sm">{response.decision === 'ACCEPTED' && refundVerified
        ? t('commerce.claim.proposal.verifiedAcceptance') : t(`commerce.claim.proposal.decisions.${response.decision}`)}</p>}
      {response?.decision === 'DECLINED' && <p className="text-sm">
        {t('commerce.claim.proposal.disputeGuidance')}{' '}
        <a className="underline" href={disputeGuidanceUrl} target="_blank" rel="noopener noreferrer" referrerPolicy="no-referrer">
          {t('commerce.claim.proposal.disputeGuidanceLink')}
        </a>
      </p>}
      {!vendorId && !response && (canAccept || canDecline) && <>
        {!canConfirm && <div className="flex flex-wrap gap-2">
          {canAccept && <Button type="button" size="sm" variant="secondary" disabled={busy}
            onClick={() => { setDecision('ACCEPTED'); setSaveError(false); }}>{t('commerce.claim.proposal.accept')}</Button>}
          {canDecline && <Button type="button" size="sm" variant="secondary" disabled={busy}
            onClick={() => { setDecision('DECLINED'); setSaveError(false); }}>{t('commerce.claim.proposal.decline')}</Button>}
        </div>}
        {decision && canConfirm && <form className="space-y-2" onSubmit={respond}>
          <p className="text-sm">{t(`commerce.claim.proposal.confirm.${decision}`, terms)}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="submit" size="sm" loading={busy}>{t(`commerce.claim.proposal.submitDecision.${decision}`)}</Button>
            <Button type="button" size="sm" variant="secondary" disabled={busy}
              onClick={() => { setDecision(null); setSaveError(false); }}>{t('commerce.claim.proposal.cancelDecision')}</Button>
          </div>
        </form>}
      </>}
      {!response && saveError && <p role="alert" className="text-sm">{t('commerce.claim.proposal.responseError')}</p>}
    </section>;
  }
  return <>
    {result.isError && <p role="alert" className="text-sm">{t('commerce.claim.proposal.readError')}</p>}
    {sellerApproved && canPropose && limitMinor && <form className="space-y-2" onSubmit={submit}>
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
