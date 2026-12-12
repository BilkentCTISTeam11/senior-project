import { type ApiPaths } from '@keyif/api-client';
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, isApiError, type RequestOptions } from '../api/client';
import { Button } from '../components/ui/Button';
import { PrivateOrderPhoto } from './PrivateOrderPhoto';

type Endpoint = ApiPaths['/api/v1/commerce/orders/{orderId}/claims/{claimId}/evidence'];
type Evidence = Endpoint['get']['responses'][200]['content']['application/json'];
type Batch = Endpoint['post']['responses'][201]['content']['application/json'];
type Shipment = ApiPaths['/api/v1/commerce/orders/{id}/shipment']['get']['responses'][200]['content']['application/json'];
type Scope = NonNullable<RequestOptions['principalScope']>;
type Props = Scope & { path: string; onRefresh?: () => Promise<unknown>; comparison?: { shipmentPath: string; canReadShipment: boolean } };
const formats = ['image/jpeg', 'image/png', 'image/webp'];

function UploadEvidence({ path, id, vendorId, refresh }: Props & { refresh: () => Promise<unknown> }) {
  const { t } = useTranslation();
  const guidanceId = useId();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const attempt = useRef<{ key: string; body: FormData } | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current) return;
    const form = event.currentTarget;
    const body = new FormData(form);
    const photos = body.getAll('photos') as File[];
    if (photos.length < 1 || photos.length > 3 || photos.some((photo) =>
      !photo.size || photo.size > 3 * 1024 * 1024 || (photo.type && !formats.includes(photo.type)))) {
      setNotice('commerce.claim.evidence.invalid');
      return;
    }
    const submission = attempt.current ??= { key: crypto.randomUUID(), body };
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setNotice(null);
    try {
      await api<Batch>(path, { method: 'POST', body: submission.body, headers: { 'Idempotency-Key': submission.key },
        cache: 'no-store', signal: controller.signal, principalScope: { id, vendorId } });
      if (!controller.signal.aborted) {
        form.reset();
        attempt.current = null;
      }
    } catch {
      if (!controller.signal.aborted) setNotice('commerce.claim.evidence.saveError');
    } finally {
      if (!controller.signal.aborted) await refresh();
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <form className="space-y-2" onSubmit={(event) => void submit(event)}>
    <label className="block space-y-1">
      <span className="block text-sm font-semibold">{t('commerce.claim.evidence.add')}</span>
      <input type="file" name="photos" multiple required disabled={busy} accept={formats.join(',')} aria-describedby={guidanceId}
        className="block max-w-full text-sm" onChange={() => { attempt.current = null; setNotice(null); }} />
    </label>
    <p id={guidanceId} className="text-sm">{t('commerce.claim.evidence.instructions')}</p>
    <Button type="submit" size="sm" loading={busy}>{t('commerce.claim.evidence.upload')}</Button>
    {notice && <p role="alert" className="text-sm">{t(notice)}</p>}
  </form>;
}

function ShipmentComparison({ path, id, vendorId, available }: Scope & { path: string; available: boolean }) {
  const { t } = useTranslation();
  const shipment = useQuery({
    queryKey: ['commerce-shipment', id, vendorId, path], enabled: available,
    queryFn: ({ signal }) => api<Shipment>(path, { signal, cache: 'no-store', principalScope: { id, vendorId } }),
    retry: false, gcTime: 0,
  });
  const title = t('commerce.claim.comparison.shipment');
  const denied = isApiError(shipment.error) && [403, 404].includes(shipment.error.statusCode);
  const unavailable = !available || denied;
  return <section className="min-w-0 space-y-2" aria-label={title}>
    <p className="text-sm font-semibold">{title}</p>
    {unavailable && <p className="text-sm">{t('commerce.claim.comparison.shipmentUnavailable')}</p>}
    {!unavailable && shipment.isPending && <p role="status">{t('common.loading')}</p>}
    {!unavailable && shipment.isError && <div className="space-y-2">
      <p role="alert">{t('commerce.shipment.loadError')}</p>
      <Button type="button" variant="secondary" size="sm" onClick={() => void shipment.refetch()}>{t('commerce.claim.comparison.retry')}</Button>
    </div>}
    {!unavailable && shipment.data && <ul className="space-y-2">
      {shipment.data.photos.map((photo, index) => <li key={photo.id}>
        <PrivateOrderPhoto path={`${path}/photos/${photo.id}`} id={id} vendorId={vendorId}
          alt={t('commerce.shipment.photoAlt', { index: index + 1 })} errorText={t('commerce.shipment.photoError')}
          retryLabel={t('commerce.claim.comparison.retry')} />
      </li>)}
    </ul>}
  </section>;
}

function ClaimEvidenceContent({ path, id, vendorId, onRefresh, comparison }: Props) {
  const { t } = useTranslation();
  const evidence = useQuery({
    queryKey: ['claim-evidence', id, vendorId, path],
    queryFn: ({ signal }) => api<Evidence>(path, { signal, cache: 'no-store', principalScope: { id, vendorId } }),
    retry: false, gcTime: 0,
  });
  const denied = isApiError(evidence.error) && [401, 403, 404].includes(evidence.error.statusCode);
  const data = denied ? undefined : evidence.data;
  return <div className="space-y-3">
    <div className={comparison ? 'grid gap-4 md:grid-cols-3' : 'space-y-3'}>
      {comparison && <ShipmentComparison path={comparison.shipmentPath} available={comparison.canReadShipment} id={id} vendorId={vendorId} />}
      {evidence.isPending && <p role="status">{t('common.loading')}</p>}
      {evidence.isError && <div className="space-y-2">
        <p role="alert">{t('commerce.claim.evidence.readError')}</p>
        {comparison && !denied && <Button type="button" variant="secondary" size="sm" onClick={() => void evidence.refetch()}>{t('commerce.claim.comparison.retry')}</Button>}
      </div>}
      {!comparison && data?.batches.length === 0 && <p className="text-sm">{t('commerce.claim.evidence.empty')}</p>}
      {(['BUYER', 'VENDOR'] as const).map((side) => {
        if (!data) return null;
        const photos = data.batches.filter((batch) => batch.side === side).flatMap((batch) => batch.photos);
        if (!photos.length && !comparison) return null;
        const label = t(`commerce.claim.evidence.sides.${side}`);
        return <section key={side} className="min-w-0 space-y-2" aria-label={label}>
          <p className="text-sm font-semibold">{label}</p>
          {!photos.length && <p className="text-sm">{t('commerce.claim.evidence.empty')}</p>}
          <ul className={comparison ? 'space-y-2' : 'grid gap-3 sm:grid-cols-2'}>
            {photos.map((photo, index) => <li key={photo.id}>
              <PrivateOrderPhoto path={`${path}/photos/${photo.id}`} id={id} vendorId={vendorId}
                alt={t('commerce.claim.evidence.alt', { side: label, index: index + 1 })}
                errorText={t('commerce.shipment.photoError')} retryLabel={comparison ? t('commerce.claim.comparison.retry') : undefined} />
            </li>)}
          </ul>
        </section>;
      })}
    </div>
    {data?.canUpload && <UploadEvidence path={path} id={id} vendorId={vendorId}
      refresh={() => Promise.all([evidence.refetch(), onRefresh?.()])} />}
  </div>;
}

export function ClaimEvidence(props: Props) {
  const { t } = useTranslation();
  const [expanded, setExpanded] = useState(false);
  return <div className="space-y-3">
    <Button type="button" size="sm" variant="secondary" aria-expanded={expanded} onClick={() => {
      if (!expanded) void props.onRefresh?.();
      setExpanded(!expanded);
    }}>
      {props.comparison ? t(expanded ? 'commerce.claim.comparison.hide' : 'commerce.claim.comparison.show')
        : t(expanded ? 'commerce.claim.evidence.hide' : 'commerce.claim.evidence.show')}
    </Button>
    {expanded && <ClaimEvidenceContent {...props} />}
  </div>;
}
