import { useQuery } from '@tanstack/react-query';
import { MapPin } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { Alert } from '../../components/ui/Alert';
import { Card, SectionLabel } from '../../components/ui/Card';

interface VendorMe {
  id: string;
  companyName: string;
  slug: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';
  decisionReason: string | null;
  locations: { id: string; name: string; address: string; city: string; district: string | null; latitude: number | null }[];
  _count: { products: number; inquiries: number };
  entitlements: { plan: { name: string; code: string }; activeListings: { used: number; limit: number | null } };
}

export const vendorMeKey = ['vendor', 'me'] as const;
export const useVendorMe = () => useQuery({ queryKey: vendorMeKey, queryFn: () => api<VendorMe>('/vendor/me') });

/** Vendor portal landing: application status banner, quota, store locations. Products arrive in Faz 2. */
export function VendorHomePage() {
  const { t } = useTranslation();
  const me = useVendorMe();
  const v = me.data;
  if (!v) return <p className="text-ink-500">{t('common.loading')}</p>;

  const tone = v.status === 'APPROVED' ? 'success' : v.status === 'PENDING' ? 'warning' : 'danger';

  return (
    <div className="space-y-5">
      <div>
        <h1 className="text-2xl font-semibold tracking-tight">{v.companyName}</h1>
        <p className="text-sm text-ink-500">/{v.slug}</p>
      </div>

      <Alert tone={tone}>
        <strong>{t(`vendor.status.${v.status}`)}</strong>
        {' — '}
        {t(`vendor.statusHint.${v.status}`)}
        {v.decisionReason && <span className="block mt-1">{t('vendor.reason')}: {v.decisionReason}</span>}
      </Alert>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Card className="p-4">
          <p className="text-xs text-ink-500">{t('vendor.listings')}</p>
          <p className="mt-1 text-2xl font-semibold">
            {v.entitlements.activeListings.used}
            <span className="text-base text-ink-500"> / {v.entitlements.activeListings.limit ?? '∞'}</span>
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-ink-500">{t('vendor.inquiries')}</p>
          <p className="mt-1 text-2xl font-semibold">{v._count.inquiries}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-ink-500">{t('profile.plan')}</p>
          <p className="mt-1 text-base font-semibold">{v.entitlements.plan.name}</p>
        </Card>
      </div>

      <SectionLabel>{t('vendor.locations')}</SectionLabel>
      <div className="space-y-2">
        {v.locations.map((l) => (
          <Card key={l.id} className="flex items-start gap-3 p-4">
            <MapPin className="mt-0.5 size-4 text-ink-500" aria-hidden />
            <div>
              <p className="font-medium">{l.name}</p>
              <p className="text-sm text-ink-700">
                {l.address}, {l.district ? `${l.district}, ` : ''}
                {l.city}
              </p>
              {l.latitude === null && <p className="text-xs text-warning-600">{t('vendor.notGeocoded')}</p>}
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}
