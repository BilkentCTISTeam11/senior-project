import { type ApiPaths } from '@keyif/api-client';
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, isApiError } from '../api/client';
import { Button } from '../components/ui/Button';
import { buyerRequest, type Checkout } from './buyer-commerce';
import { ClaimEvidence } from './ClaimEvidence';
import { ClaimInspection, useClaimInspection } from './ClaimInspection';
import { ClaimRefundProposal } from './ClaimRefundProposal';

type Order = Checkout['orders'][number];
type ClaimKind = Order['eligibleClaimKinds'][number];
type Claim = ApiPaths['/api/v1/commerce/orders/{id}/claims/open']['get']['responses'][200]['content']['application/json'];

type CaseProps = { orderId: string; principalId: string; vendorId?: string; revision: number; canReadShipment?: boolean; verifiedClaimId?: string };

export function OpenOrderClaim({ orderId, principalId, vendorId, revision, canReadShipment = true, verifiedClaimId }: CaseProps) {
  const { t } = useTranslation();
  const orderPath = `${vendorId ? '/vendor' : ''}/commerce/orders/${orderId}`;
  const principalScope = { id: principalId, vendorId };
  const claim = useQuery({
    queryKey: ['open-order-claim', principalId, vendorId, orderId, revision],
    queryFn: ({ signal }) => api<Claim>(`${orderPath}/claims/open`, { signal, cache: 'no-store', principalScope }),
    gcTime: 0,
    retry: false,
    refetchOnWindowFocus: 'always',
  });
  if (claim.isPending) return <p role="status">{t('common.loading')}</p>;
  if (claim.isError) return <p role="alert">{t('commerce.claim.readError')}</p>;
  const casePath = `${orderPath}/claims/${claim.data.id}`;
  const key = JSON.stringify([principalId, vendorId, casePath]);
  return <div className="space-y-2" key={key}>
    <p className="text-sm font-semibold">{t('commerce.claim.openCase', { reason: t(`commerce.claim.reasons.${claim.data.kind}`) })}</p>
    <OrderClaimDetails casePath={casePath} shipmentPath={`${orderPath}/shipment`} {...principalScope} revision={revision}
      canReadShipment={canReadShipment} refundVerified={claim.data.id === verifiedClaimId} />
  </div>;
}

function OrderClaimDetails({ casePath, shipmentPath, id, vendorId, revision, canReadShipment, refundVerified }: {
  casePath: string; shipmentPath: string; id: string; vendorId?: string; revision: number; canReadShipment: boolean; refundVerified: boolean;
}) {
  const scope = { id, vendorId };
  const inspectionPath = `${casePath}/inspection`;
  const inspection = useClaimInspection(inspectionPath, scope);
  return <>
    <ClaimInspection path={inspectionPath} {...scope} result={inspection} />
    {!inspection.denied && <ClaimEvidence path={`${casePath}/evidence`} {...scope} onRefresh={() => inspection.query.refetch()}
      comparison={inspection.data?.inspection ? { shipmentPath, canReadShipment } : undefined} />}
    {inspection.data?.inspection && <ClaimRefundProposal path={`${casePath}/proposal`} {...scope}
      revision={revision} sellerApproved={Boolean(vendorId) && canReadShipment} refundVerified={refundVerified} />}
  </>;
}

export function BuyerOrderClaim({ order, buyerId, refreshing, refresh }: {
  order: Order; buyerId: string; refreshing: boolean; refresh: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const explanationId = useId();
  const [expanded, setExpanded] = useState(false);
  const [kind, setKind] = useState<ClaimKind | ''>('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const attempt = useRef<{ kind: ClaimKind; key: string } | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (refreshing || request.current || !kind || !order.eligibleClaimKinds.includes(kind)) return;
    if (attempt.current?.kind !== kind) attempt.current = { kind, key: crypto.randomUUID() };
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setError(null);
    try {
      await buyerRequest<Claim>(buyerId, `/commerce/orders/${order.id}/claims`, {
        method: 'POST', signal: controller.signal, cache: 'no-store',
        headers: { 'Idempotency-Key': attempt.current.key }, body: { revision: order.stateRevision, kind },
      });
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(isApiError(cause) && cause.statusCode === 409 ? 'commerce.claim.changed' : 'commerce.claim.submitError');
      }
    } finally {
      if (!controller.signal.aborted) await refresh();
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  if (order.hasOpenClaim) return <OpenOrderClaim orderId={order.id} principalId={buyerId} revision={order.stateRevision}
    verifiedClaimId={order.verifiedClaimRefund?.claimId} />;
  if (!order.eligibleClaimKinds?.length) return null;
  return <div className="space-y-2 border-t border-ink-200 pt-3">
    <Button type="button" size="sm" variant="secondary" aria-expanded={expanded} disabled={busy || refreshing}
      onClick={() => { setExpanded(!expanded); setError(null); }}>{t('commerce.claim.open')}</Button>
    {expanded && <form className="space-y-2" onSubmit={(event) => void submit(event)}>
      <p className="text-sm" id={explanationId}>{t('commerce.claim.explanation')}</p>
      <label className="block space-y-1">
        <span className="block text-sm">{t('commerce.claim.reason')}</span>
        <select className="min-h-11 w-full rounded-lg border border-ink-200 bg-white px-3 sm:max-w-xs"
          aria-describedby={explanationId} value={kind} disabled={busy || refreshing} required
          onChange={(event) => setKind(event.target.value as ClaimKind | '')}>
          <option value="">{t('commerce.claim.chooseReason')}</option>
          {order.eligibleClaimKinds.map((option) => <option key={option} value={option}>{t(`commerce.claim.reasons.${option}`)}</option>)}
        </select>
      </label>
      <Button type="submit" size="sm" loading={busy} disabled={!kind || refreshing}>{t('commerce.claim.submit')}</Button>
      {error && <p role="alert" className="text-sm">{t(error)}</p>}
    </form>}
  </div>;
}
