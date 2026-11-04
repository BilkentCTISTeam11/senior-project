import { useQuery } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, apiDownload } from '../../api/client';
import { type Paged } from '../../admin/api';
import { useAdminMe } from '../../admin/access.api';
import { AdminCard } from '../../admin/components/AdminCard';
import { AdminPage } from '../../admin/components/AdminPage';
import { BarChart } from '../../admin/components/BarChart';
import { ErrorState } from '../../admin/components/StateViews';
import { FilterChips, StatTile } from '../../admin/components/StatTile';
import { SubNav } from '../../admin/components/SubNav';
import { type Analytics, analyticsQuery, type Period, useAnalytics } from '../../admin/insights.api';
import { overviewNav } from '../../admin/nav';
import { adminButton, adminControl } from '../../admin/styles';
import { useCategoryTree, useCategoryName } from '../../catalog/categories.api';
import { Button } from '../../components/ui/Button';

interface View {
  days: Period;
  categoryId?: string;
  vendorId?: string;
}

const STORAGE_KEY = 'keyif.admin.analytics.view';

/** "Görünümü kaydet": the filters are remembered in this browser only. */
function savedView(): View {
  try {
    const raw = localStorage.getItem(STORAGE_KEY);
    const v = raw ? (JSON.parse(raw) as View) : null;
    if (v && ['7', '30', '90'].includes(v.days)) return v;
  } catch {
    // Storage may be unavailable (private window); the defaults apply.
  }
  return { days: '30' };
}

const signed = (n: number | null) => (n === null ? null : `${n > 0 ? '+' : ''}${n.toLocaleString('tr-TR')}%`);
const compact = (n: number) => (n >= 10_000 ? `${(n / 1000).toLocaleString('tr-TR', { maximumFractionDigits: 1 })}K` : n.toLocaleString('tr-TR'));

/**
 * A16 Platform Analitiği [FR-ADM-05]: product views, design placements and inquiries against the previous period,
 * the trend, the most viewed categories and how content quality relates to engagement. All from the interaction
 * log and inquiry threads; there is no "vendor redirect" event, so that card is not shown (K7).
 */
export function AdminAnalyticsPage() {
  const { t, i18n } = useTranslation();
  const [view, setView] = useState<View>(savedView);
  const [saved, setSaved] = useState(false);
  const analytics = useAnalytics(view);
  const categories = useCategoryTree({ sparse: true });
  const me = useAdminMe();
  const canVendors = Boolean(me.data?.areas.includes('vendors'));
  const vendors = useQuery({
    queryKey: ['admin', 'analytics', 'vendor-options'],
    queryFn: () => api<Paged<{ id: string; companyName: string }>>('/admin/vendors?status=APPROVED&limit=200'),
    enabled: canVendors,
  });
  const change = (patch: Partial<View>) => {
    setSaved(false);
    setView((v) => ({ ...v, ...patch }));
  };
  const save = () => {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(view));
      setSaved(true);
    } catch {
      setSaved(false);
    }
  };

  return (
    <AdminPage
      title={t('admin.analytics.title')}
      description={t('admin.analytics.subtitle')}
      subNav={<SubNav items={overviewNav} label={t('admin.nav.overview')} />}
      actions={
        <>
          <Button variant="secondary" className={adminButton.secondary} onClick={() => void apiDownload(`/admin/analytics/export.csv?${analyticsQuery(view)}`, 'renoda-platform-analitigi.csv')}>
            {t('admin.overview.export')}
          </Button>
          <Button variant="primary" className={adminButton.primary} onClick={save}>
            {saved ? t('admin.analytics.saved') : t('admin.analytics.save')}
          </Button>
        </>
      }
    >
      <div className="flex flex-wrap items-end gap-3 rounded-xl bg-white p-2.5">
        <FilterChips
          label={t('admin.analytics.period')}
          value={view.days}
          onChange={(days) => change({ days })}
          options={(['7', '30', '90'] as const).map((value) => ({ value, label: t('admin.analytics.lastDays', { count: Number(value) }) }))}
        />
        <div className="w-[220px] space-y-[7px]">
          <label htmlFor="an-cat" className="block text-xs font-semibold text-ink-700">
            {t('admin.analytics.category')}
          </label>
          <select id="an-cat" value={view.categoryId ?? ''} onChange={(e) => change({ categoryId: e.target.value || undefined })} className={adminControl}>
            <option value="">{t('admin.analytics.allCategories')}</option>
            {(categories.data ?? []).flatMap((root) => [root, ...root.children]).map((c) => (
              <option key={c.id} value={c.id}>
                {c.depth > 0 ? '— ' : ''}
                {c.name}
              </option>
            ))}
          </select>
        </div>
        {canVendors && (
          <div className="w-[220px] space-y-[7px]">
            <label htmlFor="an-vendor" className="block text-xs font-semibold text-ink-700">
              {t('admin.analytics.vendor')}
            </label>
            <select id="an-vendor" value={view.vendorId ?? ''} onChange={(e) => change({ vendorId: e.target.value || undefined })} className={adminControl}>
              <option value="">{t('admin.analytics.allVendors')}</option>
              {(vendors.data?.items ?? []).map((v) => (
                <option key={v.id} value={v.id}>
                  {v.companyName}
                </option>
              ))}
            </select>
          </div>
        )}
        {analytics.data && (
          <span className="ml-auto pb-2.5 text-xs text-ink-500">
            {new Date(analytics.data.period.from).toLocaleDateString(i18n.language, { day: 'numeric', month: 'long' })} – {new Date(analytics.data.period.to).toLocaleDateString(i18n.language, { day: 'numeric', month: 'long', year: 'numeric' })}
          </span>
        )}
      </div>

      {analytics.isPending ? (
        <p className="text-ink-500" role="status">
          {t('common.loading')}
        </p>
      ) : analytics.isError ? (
        <AdminCard>
          <ErrorState error={analytics.error} onRetry={() => void analytics.refetch()} />
        </AdminCard>
      ) : (
        <Body data={analytics.data} />
      )}
    </AdminPage>
  );
}

function Body({ data }: { data: Analytics }) {
  const { t, i18n } = useTranslation();
  const categoryName = useCategoryName();
  const { cards, quality } = data;
  const changeHint = (c: number | null) => (c === null ? t('admin.analytics.noPrevious') : t('admin.analytics.vsPrevious', { change: signed(c) }));
  const fmtBucket = (iso: string) => new Date(iso).toLocaleDateString(i18n.language, { day: 'numeric', month: 'short', timeZone: 'UTC' });
  const bars = data.trend.map((r) => ({
    key: r.at,
    label: fmtBucket(r.at),
    value: r.views,
    details: [
      `${data.period.bucket === 'week' ? t('admin.analytics.weekOf', { date: fmtBucket(r.at) }) : fmtBucket(r.at)} · ${t('admin.analytics.viewsCount', { count: r.views })}`,
      t('admin.analytics.placesCount', { count: r.places }),
      t('admin.analytics.inquiriesCount', { count: r.inquiries }),
    ],
  }));
  const maxCat = Math.max(1, ...data.categories.map((c) => c.views));
  const group = (key: 'complete' | 'incomplete' | 'model' | 'noModel') => quality.groups[key];

  return (
    <>
      <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-4">
        <StatTile label={t('admin.analytics.cards.views')} value={compact(cards.views.value)} tone="neutral" hint={changeHint(cards.views.change)} />
        <StatTile label={t('admin.analytics.cards.places')} value={compact(cards.places.value)} tone="neutral" hint={changeHint(cards.places.change)} />
        <StatTile label={t('admin.analytics.cards.inquiries')} value={compact(cards.inquiries.value)} tone="neutral" hint={changeHint(cards.inquiries.change)} />
        <StatTile label={t('admin.analytics.cards.activeVendors')} value={cards.activeVendors.value} tone="neutral" hint={t('admin.analytics.cards.newlyApproved', { count: cards.activeVendors.newlyApproved })} />
      </div>

      <div className="grid grid-cols-1 items-start gap-6 xl:grid-cols-[1.8fr_1fr]">
        <AdminCard title={t('admin.analytics.trend')} actions={<span className="text-xs font-semibold text-copper-600">{t(`admin.analytics.bucket.${data.period.bucket}`)}</span>}>
          <BarChart bars={bars} caption={t('admin.analytics.trend')} emptyNote={t('admin.analytics.emptyTrend')} />
          <p className="mt-3 text-xs text-ink-500">{t('admin.analytics.trendHint')}</p>
        </AdminCard>

        <div className="space-y-6">
          <AdminCard title={t('admin.analytics.categories')} actions={<span className="text-xs font-semibold text-copper-600">{t('admin.analytics.byViews')}</span>}>
            {data.categories.length === 0 ? (
              <p className="text-[13px] text-ink-500">{t('admin.analytics.noViews')}</p>
            ) : (
              <ul className="space-y-3 text-[13px]">
                {data.categories.map((c) => (
                  <li key={c.id}>
                    <div className="flex items-center gap-3">
                      <span className="flex-1 font-semibold text-ink-950">{categoryName(c)}</span>
                      <span className="text-ink-700">{compact(c.views)}</span>
                    </div>
                    <div className="mt-1 h-1.5 rounded-full bg-ink-100" aria-hidden>
                      <div className="h-full rounded-full bg-copper-500" style={{ width: `${(c.views / maxCat) * 100}%` }} />
                    </div>
                  </li>
                ))}
              </ul>
            )}
          </AdminCard>

          <AdminCard title={t('admin.analytics.quality')} subtitle={t('admin.analytics.qualityHint')}>
            <dl className="divide-y divide-ink-100 text-[13px]">
              {(
                [
                  ['complete', 'incomplete', quality.completeLift],
                  ['model', 'noModel', quality.modelLift],
                ] as const
              ).map(([a, b, lift]) => (
                <div key={a} className="py-3">
                  <div className="flex items-center gap-3">
                    <dt className="flex-1 font-semibold text-ink-950">{t(`admin.analytics.groups.${a}`)}</dt>
                    <dd className="font-semibold text-ink-950">{lift === null ? '—' : t('admin.analytics.lift', { change: signed(lift) })}</dd>
                  </div>
                  <dd className="mt-1 text-xs text-ink-500">
                    {t('admin.analytics.groupLine', { products: group(a)?.products ?? 0, views: group(a)?.views ?? 0 })} · {t(`admin.analytics.groups.${b}`)}:{' '}
                    {t('admin.analytics.groupLine', { products: group(b)?.products ?? 0, views: group(b)?.views ?? 0 })}
                  </dd>
                </div>
              ))}
            </dl>
          </AdminCard>
        </div>
      </div>
    </>
  );
}
