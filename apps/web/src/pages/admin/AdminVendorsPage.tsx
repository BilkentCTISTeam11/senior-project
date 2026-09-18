import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { Store } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { Chip } from '../../components/ui/Chip';

type Status = 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';

interface AdminVendor {
  id: string;
  companyName: string;
  slug: string;
  taxId: string;
  status: Status;
  decisionReason: string | null;
  createdAt: string;
  user: { email: string; name: string; emailVerified: boolean };
  locations: { id: string; name: string; city: string; district: string | null }[];
  plan: { code: string; name: string; listingQuota: number | null };
  _count: { products: number };
}

const STATUSES: Status[] = ['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED'];

/** Screen 39 — Admin · vendor approval queue [FR-ADM-01]. The only admin function in the First Increment. */
export function AdminVendorsPage() {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const [status, setStatus] = useState<Status>('PENDING');
  const [reasons, setReasons] = useState<Record<string, string>>({});
  const list = useQuery({
    queryKey: ['admin', 'vendors', status],
    queryFn: () => api<AdminVendor[]>(`/admin/vendors?status=${status}`),
  });
  const decide = useMutation({
    mutationFn: ({
      id,
      action,
      reason,
    }: {
      id: string;
      action: 'approve' | 'reject' | 'suspend';
      reason?: string;
    }) => api(`/admin/vendors/${id}/${action}`, { method: 'POST', body: reason ? { reason } : {} }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['admin', 'vendors'] }),
  });

  return (
    <div className="space-y-4">
      <h1 className="text-xl font-semibold tracking-tight">{t('admin.vendors.title')}</h1>
      <div className="flex flex-wrap gap-2">
        {STATUSES.map((s) => (
          <Chip key={s} active={s === status} onClick={() => setStatus(s)}>
            {t(`admin.vendors.filters.${s}`)}
          </Chip>
        ))}
      </div>

      {list.isPending && <p className="text-ink-500">{t('common.loading')}</p>}
      {list.data?.length === 0 && (
        <p className="text-sm text-ink-500">{t('admin.vendors.empty')}</p>
      )}

      <div className="space-y-3">
        {list.data?.map((v) => {
          const city = v.locations[0]?.city;
          const actionable = v.status === 'PENDING' || v.status === 'APPROVED';
          return (
            <Card key={v.id} className="p-3">
              <div className="flex flex-wrap items-center gap-3">
                <span className="flex size-10 shrink-0 items-center justify-center rounded-lg bg-ink-100 text-ink-500">
                  <Store className="size-4" aria-hidden />
                </span>
                <div className="min-w-0 flex-1">
                  <h2 className="truncate text-sm font-semibold">
                    {v.companyName} — {t('fields.taxId')} {v.taxId}
                  </h2>
                  <p className="truncate text-xs text-ink-500">
                    {city ? `${city} · ` : ''}
                    {v.user.email}
                    {v.user.emailVerified ? ' ✓' : ''} ·{' '}
                    {new Date(v.createdAt).toLocaleDateString('tr-TR')}
                  </p>
                  {v.decisionReason && (
                    <p className="mt-0.5 text-xs text-danger-600">{v.decisionReason}</p>
                  )}
                </div>
                {actionable && (
                  <div className="flex gap-2">
                    {v.status === 'PENDING' && (
                      <Button
                        size="sm"
                        className="h-8 rounded-lg px-3 text-xs"
                        loading={decide.isPending && decide.variables?.id === v.id}
                        onClick={() =>
                          decide.mutate({ id: v.id, action: 'approve', reason: reasons[v.id] })
                        }
                      >
                        {t('admin.vendors.approve')}
                      </Button>
                    )}
                    <Button
                      size="sm"
                      variant="secondary"
                      className="h-8 rounded-lg px-3 text-xs"
                      disabled={!reasons[v.id]}
                      title={!reasons[v.id] ? t('admin.vendors.reasonRequired') : undefined}
                      onClick={() =>
                        decide.mutate({
                          id: v.id,
                          action: v.status === 'PENDING' ? 'reject' : 'suspend',
                          reason: reasons[v.id],
                        })
                      }
                    >
                      {v.status === 'PENDING'
                        ? t('admin.vendors.reject')
                        : t('admin.vendors.suspend')}
                    </Button>
                  </div>
                )}
              </div>
              {actionable && (
                <input
                  aria-label={t('admin.vendors.reason')}
                  placeholder={t('admin.vendors.reason')}
                  className="mt-3 h-9 w-full rounded-lg border border-ink-200 bg-white px-3 text-sm placeholder:text-ink-500 focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
                  value={reasons[v.id] ?? ''}
                  onChange={(e) => setReasons((r) => ({ ...r, [v.id]: e.target.value }))}
                />
              )}
            </Card>
          );
        })}
      </div>
    </div>
  );
}
