import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { cn } from '../../lib/cn';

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

/** Admin console — vendor approval queue [FR-ADM-01]. The only admin function in the First Increment. */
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
    mutationFn: ({ id, action, reason }: { id: string; action: 'approve' | 'reject' | 'suspend'; reason?: string }) =>
      api(`/admin/vendors/${id}/${action}`, { method: 'POST', body: reason ? { reason } : {} }),
    onSuccess: () => void qc.invalidateQueries({ queryKey: ['admin', 'vendors'] }),
  });

  const statuses: Status[] = ['PENDING', 'APPROVED', 'REJECTED', 'SUSPENDED'];

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">{t('admin.vendors.title')}</h1>
      <div className="flex flex-wrap gap-2">
        {statuses.map((s) => (
          <button
            key={s}
            type="button"
            onClick={() => setStatus(s)}
            className={cn(
              'rounded-full border px-3 py-1 text-sm',
              s === status ? 'border-ink-950 bg-ink-950 text-ink-50' : 'border-ink-300 bg-white text-ink-700',
            )}
          >
            {t(`vendor.status.${s}`)}
          </button>
        ))}
      </div>

      {list.isPending && <p className="text-ink-500">{t('common.loading')}</p>}
      {list.data?.length === 0 && <p className="text-ink-500">{t('admin.vendors.empty')}</p>}

      <div className="space-y-3">
        {list.data?.map((v) => (
          <Card key={v.id} className="p-4">
            <div className="flex flex-wrap items-start justify-between gap-2">
              <div>
                <h2 className="text-lg font-semibold">{v.companyName}</h2>
                <p className="text-sm text-ink-700">
                  {v.user.name} · {v.user.email} {v.user.emailVerified ? '✓' : ''}
                </p>
                <p className="text-sm text-ink-500">
                  {t('fields.taxId')}: {v.taxId} · {v.locations.map((l) => `${l.name} (${l.district ?? ''} ${l.city})`).join(', ')}
                </p>
                <p className="text-xs text-ink-500">{new Date(v.createdAt).toLocaleString('tr-TR')}</p>
                {v.decisionReason && <p className="mt-1 text-sm text-danger-600">{v.decisionReason}</p>}
              </div>
              <span className="rounded-full bg-ink-100 px-2 py-0.5 text-xs font-medium">{t(`vendor.status.${v.status}`)}</span>
            </div>

            {(v.status === 'PENDING' || v.status === 'APPROVED') && (
              <div className="mt-4 flex flex-wrap items-end gap-2">
                <label className="flex-1 space-y-1 text-sm">
                  <span className="text-ink-700">{t('admin.vendors.reason')}</span>
                  <input
                    className="h-10 w-full rounded-lg border border-ink-300 px-3"
                    value={reasons[v.id] ?? ''}
                    onChange={(e) => setReasons((r) => ({ ...r, [v.id]: e.target.value }))}
                  />
                </label>
                {v.status === 'PENDING' && (
                  <Button size="sm" onClick={() => decide.mutate({ id: v.id, action: 'approve', reason: reasons[v.id] })}>
                    {t('admin.vendors.approve')}
                  </Button>
                )}
                <Button
                  size="sm"
                  variant="danger"
                  disabled={!reasons[v.id]}
                  onClick={() => decide.mutate({ id: v.id, action: v.status === 'PENDING' ? 'reject' : 'suspend', reason: reasons[v.id] })}
                >
                  {v.status === 'PENDING' ? t('admin.vendors.reject') : t('admin.vendors.suspend')}
                </Button>
              </div>
            )}
          </Card>
        ))}
      </div>
    </div>
  );
}
