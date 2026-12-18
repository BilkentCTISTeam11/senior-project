import { type ApiPaths } from '@keyif/api-client';
import { useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isApiError } from '../api/client';
import { Button } from '../components/ui/Button';
import { buyerRequest } from './buyer-commerce';

type Confirmation = ApiPaths['/api/v1/commerce/orders/{id}/confirm-delivery']['post'];
type Receipt = Confirmation['responses'][200]['content']['application/json'];
type Request = Confirmation['requestBody']['content']['application/json'];

export function DeliveryConfirmation({ buyerId, orderId, revision, refreshing, refreshOrder }: {
  buyerId: string; orderId: string; revision: number; refreshing: boolean; refreshOrder: () => Promise<unknown>;
}) {
  const { t } = useTranslation();
  const promptId = useId();
  const [prompt, setPrompt] = useState(false);
  const [busy, setBusy] = useState(false);
  const [recorded, setRecorded] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);

  async function confirm() {
    if (!prompt || refreshing || recorded || request.current) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    setNotice(null);
    const body: Request = { revision };
    try {
      await buyerRequest<Receipt>(buyerId, `/commerce/orders/${orderId}/confirm-delivery`, {
        method: 'POST', body, signal: controller.signal, cache: 'no-store',
      });
      if (!controller.signal.aborted) setRecorded(true);
    } catch (error) {
      if (!controller.signal.aborted) {
        const stale = isApiError(error) && error.code === 'COMMERCE_ORDER_STATE_CONFLICT';
        setNotice(stale ? 'commerce.delivery.changed' : 'commerce.delivery.unverified');
      }
    } finally {
      if (!controller.signal.aborted) {
        setPrompt(false);
        await refreshOrder();
      }
      request.current = null;
      if (!controller.signal.aborted) setBusy(false);
    }
  }

  return <div className="space-y-2 border-t border-ink-200 pt-3">
    {recorded ? <p role="status" className="text-sm">{t('commerce.delivery.recorded')}</p> : <>
      <Button type="button" size="sm" variant="secondary" aria-expanded={prompt} disabled={refreshing || busy}
        onClick={() => { setNotice(null); setPrompt(!prompt); }}>
        {t('commerce.delivery.open')}
      </Button>
      {prompt && <div className="space-y-2">
        <p className="text-sm" id={promptId}>{t('commerce.delivery.prompt')}</p>
        <div className="flex flex-wrap gap-2">
          <Button type="button" size="sm" aria-describedby={promptId} loading={busy} disabled={refreshing}
            onClick={() => void confirm()}>{t('commerce.delivery.confirm')}</Button>
          <Button type="button" size="sm" variant="secondary" disabled={busy} onClick={() => setPrompt(false)}>
            {t('common.cancel')}
          </Button>
        </div>
      </div>}
    </>}
    {notice && <p role="alert" className="text-sm">{t(notice)}</p>}
  </div>;
}
