import { type ApiPaths } from '@keyif/api-client';
import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, type RequestOptions } from '../api/client';
import { Button } from '../components/ui/Button';
import { PrivateOrderPhoto } from './PrivateOrderPhoto';

type Endpoint = ApiPaths['/api/v1/commerce/orders/{orderId}/claims/{claimId}/evidence'];
type Evidence = Endpoint['get']['responses'][200]['content']['application/json'];
type Batch = Endpoint['post']['responses'][201]['content']['application/json'];
type Scope = NonNullable<RequestOptions['principalScope']>;
type Props = Scope & { path: string; onRefresh?: () => Promise<unknown> };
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

function ClaimEvidenceContent({ path, id, vendorId, onRefresh }: Props) {
  const { t } = useTranslation();
  const evidence = useQuery({
    queryKey: ['claim-evidence', id, vendorId, path],
    queryFn: ({ signal }) => api<Evidence>(path, { signal, cache: 'no-store', principalScope: { id, vendorId } }),
    retry: false, gcTime: 0,
  });
  if (evidence.isPending) return <p role="status">{t('common.loading')}</p>;
  if (!evidence.data) return <p role="alert">{t('commerce.claim.evidence.readError')}</p>;
  return <div className="space-y-3">
    {evidence.isError && <p role="alert">{t('commerce.claim.evidence.readError')}</p>}
    {!evidence.data.batches.length && <p className="text-sm">{t('commerce.claim.evidence.empty')}</p>}
    {(['BUYER', 'VENDOR'] as const).map((side) => {
      const photos = evidence.data.batches.filter((batch) => batch.side === side).flatMap((batch) => batch.photos);
      if (!photos.length) return null;
      const label = t(`commerce.claim.evidence.sides.${side}`);
      return <section key={side} className="space-y-2" aria-label={label}>
        <p className="text-sm font-semibold">{label}</p>
        <ul className="grid gap-3 sm:grid-cols-2">
          {photos.map((photo, index) => <li key={photo.id}>
            <PrivateOrderPhoto path={`${path}/photos/${photo.id}`} id={id} vendorId={vendorId}
              alt={t('commerce.claim.evidence.alt', { side: label, index: index + 1 })}
              errorText={t('commerce.shipment.photoError')} />
          </li>)}
        </ul>
      </section>;
    })}
    {evidence.data.canUpload && <UploadEvidence path={path} id={id} vendorId={vendorId}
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
      {t(expanded ? 'commerce.claim.evidence.hide' : 'commerce.claim.evidence.show')}
    </Button>
    {expanded && <ClaimEvidenceContent {...props} />}
  </div>;
}
