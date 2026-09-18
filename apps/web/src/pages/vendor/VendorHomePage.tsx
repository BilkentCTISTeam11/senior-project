import { useQuery } from '@tanstack/react-query';
import { Store } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { Card, SectionLabel } from '../../components/ui/Card';
import { cn } from '../../lib/cn';

interface VendorMe {
  id: string;
  companyName: string;
  slug: string;
  status: 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';
  decisionReason: string | null;
  locations: {
    id: string;
    name: string;
    address: string;
    city: string;
    district: string | null;
    latitude: number | null;
  }[];
  _count: { products: number; inquiries: number };
  entitlements: {
    plan: { name: string; code: string };
    activeListings: { used: number; limit: number | null };
  };
}

export const vendorMeKey = ['vendor', 'me'] as const;
export const useVendorMe = () =>
  useQuery({ queryKey: vendorMeKey, queryFn: () => api<VendorMe>('/vendor/me') });

const bannerTone = {
  APPROVED: 'bg-emerald-100 text-emerald-600',
  PENDING: 'bg-copper-100 text-copper-600',
  REJECTED: 'bg-danger-600/10 text-danger-600',
  SUSPENDED: 'bg-danger-600/10 text-danger-600',
} as const;

/** Screen 35 — Vendor Portal · Home [FR-VND-01]: status banner, three stat cards, store locations. */
export function VendorHomePage() {
  const { t } = useTranslation();
  const me = useVendorMe();
  const v = me.data;
  if (!v) return <p className="text-ink-500">{t('common.loading')}</p>;

  return (
    <div className="space-y-4">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{v.companyName}</h1>
        <p className="text-xs text-ink-500">/{v.slug}</p>
      </div>

      <div
        role="status"
        className={cn('rounded-lg px-4 py-2.5 text-sm font-medium', bannerTone[v.status])}
      >
        {t(`vendor.status.${v.status}`)} — {t(`vendor.statusHint.${v.status}`)}
        {v.decisionReason && (
          <span className="mt-1 block font-normal">
            {t('vendor.reason')}: {v.decisionReason}
          </span>
        )}
      </div>

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <Card className="p-4">
          <p className="text-xs text-ink-500">{t('vendor.listings')}</p>
          <p className="mt-1 text-lg font-semibold">
            {v.entitlements.activeListings.used} / {v.entitlements.activeListings.limit ?? '∞'}
          </p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-ink-500">{t('vendor.inquiries')}</p>
          <p className="mt-1 text-lg font-semibold">{v._count.inquiries}</p>
        </Card>
        <Card className="p-4">
          <p className="text-xs text-ink-500">{t('profile.planShort')}</p>
          <p className="mt-1 text-lg font-semibold">{v.entitlements.plan.name}</p>
        </Card>
      </div>

      <SectionLabel className="text-ink-950">{t('vendor.locations')}</SectionLabel>
      <div className="space-y-2">
        {v.locations.map((l) => (
          <Card key={l.id} className="flex items-center gap-3 p-3">
            <span className="flex size-8 shrink-0 items-center justify-center rounded-md bg-copper-500 text-white">
              <Store className="size-4" aria-hidden />
            </span>
            <div className="min-w-0">
              <p className="text-sm font-semibold">{l.name}</p>
              <p className="truncate text-xs text-ink-500">
                {l.address}, {l.district ? `${l.district}, ` : ''}
                {l.city}
              </p>
              {l.latitude === null && (
                <p className="text-xs text-warning-600">{t('vendor.notGeocoded')}</p>
              )}
            </div>
          </Card>
        ))}
      </div>
    </div>
  );
}
