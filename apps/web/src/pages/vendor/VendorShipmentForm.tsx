import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, isApiError } from '../../api/client';
import { Button } from '../../components/ui/Button';

const supported = ['image/jpeg', 'image/png', 'image/webp'];
const maxPhotoSize = 3 * 1024 * 1024;

export function VendorShipmentForm({ path, id, vendorId, revision, refreshOrder }: {
  path: string; id: string; vendorId: string; revision: number; refreshOrder: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  const attempt = useRef<{ key: string; body: FormData } | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (request.current) return;
    const fields = new FormData(event.currentTarget);
    const trackingNumber = String(fields.get('trackingNumber')).trim();
    if (!/^[A-Za-z0-9][A-Za-z0-9 -]{2,63}$/.test(trackingNumber)) {
      setNotice('commerce.shipment.trackingInvalid');
      return;
    }
    const photos = fields.getAll('photos') as File[];
    if (photos.length < 1 || photos.length > 3 || photos.some((file) => !file.size || file.size > maxPhotoSize || (file.type && !supported.includes(file.type)))) {
      setNotice('commerce.shipment.photosInvalid');
      return;
    }
    fields.set('trackingNumber', trackingNumber);
    fields.set('revision', String(revision));
    const { key, body } = attempt.current ??= { key: crypto.randomUUID(), body: fields };
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setNotice(null);
    try {
      await api(path, { method: 'POST', body, headers: { 'Idempotency-Key': key },
        cache: 'no-store', signal: controller.signal, principalScope: { id, vendorId } });
    } catch (error) {
      if (controller.signal.aborted) return;
      if (isApiError(error) && error.code === 'COMMERCE_ORDER_STATE_CONFLICT') {
        attempt.current = null;
        setNotice('commerce.shipment.stale');
      } else {
        setNotice('commerce.shipment.saveError');
      }
    } finally {
      if (!controller.signal.aborted) await refreshOrder();
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <form className="rounded-xl border border-ink-200 bg-white p-4" onSubmit={(event) => void submit(event)}>
    <fieldset className="space-y-3" disabled={busy} onChange={() => { attempt.current = null; setNotice(null); }}>
      <legend className="mb-2 font-semibold">{t('commerce.shipment.dispatch')}</legend>
      <label className="block space-y-1">
        <span>{t('commerce.shipment.tracking')}</span>
        <input name="trackingNumber" required minLength={3} maxLength={64} autoComplete="off"
          className="block min-h-11 w-full rounded-lg border border-ink-200 bg-white px-3 py-2" />
      </label>
      <label className="block space-y-1">
        <span>{t('commerce.shipment.photos')}</span>
        <input className="block max-w-full text-sm" name="photos" type="file" accept={supported.join(',')} multiple required
          aria-describedby="shipment-photo-instructions" />
      </label>
      <p id="shipment-photo-instructions" className="text-sm">{t('commerce.shipment.instructions')}</p>
      <Button type="submit" loading={busy}>{t('commerce.shipment.submit')}</Button>
    </fieldset>
    {notice && <p className="mt-3 text-sm" role="alert">{t(notice)}</p>}
  </form>;
}
