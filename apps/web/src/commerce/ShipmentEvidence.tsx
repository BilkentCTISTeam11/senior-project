import { type ApiPaths } from '@keyif/api-client';
import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, isApiError, type RequestOptions } from '../api/client';
import { Button } from '../components/ui/Button';
import { PrivateOrderPhoto } from './PrivateOrderPhoto';

type Shipment = ApiPaths['/api/v1/commerce/orders/{id}/shipment']['get']['responses'][200]['content']['application/json'];
type Scope = NonNullable<RequestOptions['principalScope']>;

export function mayHaveShipment(state: string) {
  return ['SHIPPED', 'DELIVERED', 'CONFIRMED', 'DISPUTED', 'REFUNDED'].includes(state);
}

export function ShipmentEvidence({ path, id, vendorId }: Scope & { path: string }) {
  const { t, i18n } = useTranslation();
  const [showPhotos, setShowPhotos] = useState(false);
  const shipment = useQuery({
    queryKey: ['commerce-shipment', id, vendorId, path],
    queryFn: ({ signal }) => api<Shipment>(path, { signal, cache: 'no-store', principalScope: { id, vendorId } }),
    gcTime: 0,
    retry: false,
  });
  if (shipment.isPending) return <p role="status">{t('common.loading')}</p>;
  if (shipment.isError) {
    if (isApiError(shipment.error) && shipment.error.statusCode === 404) return null;
    return <p role="alert">{t('commerce.shipment.loadError')}</p>;
  }
  const { trackingNumber, shippedAt, photos } = shipment.data;
  return <section className="space-y-2">
    <h3 className="font-semibold">{t('commerce.shipment.title')}</h3>
    <dl className="grid gap-2 text-sm sm:grid-cols-2">
      <div><dt>{t('commerce.shipment.tracking')}</dt><dd className="break-all font-semibold">{trackingNumber}</dd></div>
      <div><dt>{t('commerce.shipment.shippedAt')}</dt><dd>{new Date(shippedAt).toLocaleString(i18n.language)}</dd></div>
    </dl>
    <Button size="sm" variant="secondary" aria-expanded={showPhotos} onClick={() => setShowPhotos(!showPhotos)}>
      {t(showPhotos ? 'commerce.shipment.hidePhotos' : 'commerce.shipment.showPhotos')}
    </Button>
    {showPhotos && <ul className="grid gap-3 sm:grid-cols-2">
      {photos.map((photo, index) => <li key={photo.id}>
        <PrivateOrderPhoto path={`${path}/photos/${photo.id}`} id={id} vendorId={vendorId}
          alt={t('commerce.shipment.photoAlt', { index: index + 1 })} errorText={t('commerce.shipment.photoError')} />
      </li>)}
    </ul>}
  </section>;
}
