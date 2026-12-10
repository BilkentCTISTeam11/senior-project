import { useMutation, useQueryClient } from '@tanstack/react-query';
import { useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../../api/client';
import { Button } from '../../components/ui/Button';
import { isEmbedded } from '../../embed/host';
import { planName } from '../../lib/localNames';
import { useAdminMe } from '../access.api';
import { usePlans } from '../insights.api';
import { adminControl } from '../styles';
import { AdminCard } from './AdminCard';
import { ErrorState } from './StateViews';

interface Props {
  id: string;
  audience: 'END_USER' | 'VENDOR';
  current: { code: string; name: string };
}

export function PlanAssignment({ id, audience, current }: Props) {
  const { t } = useTranslation();
  const admin = useAdminMe();
  const allowed = !isEmbedded() && admin.data?.role === 'SUPER_ADMIN' && admin.data.areas.includes('settings') && !admin.data.readOnly;
  const plans = usePlans(allowed);
  const qc = useQueryClient();
  const [selected, setSelected] = useState('');
  const [note, setNote] = useState('');
  const subject = audience === 'VENDOR' ? 'vendors' : 'users';
  const mutation = useMutation({
    mutationFn: (body: { planCode: string; note?: string }) => api(`/admin/${subject}/${id}/plan`, { method: 'POST', body }),
    onSuccess: async () => {
      setSelected('');
      setNote('');
      await Promise.all([
        qc.invalidateQueries({ queryKey: ['admin', subject] }),
        qc.invalidateQueries({ queryKey: ['admin', 'plans'] }),
      ]);
    },
  });
  if (!allowed) return null;
  const rows = plans.data?.plans.filter((plan) => plan.audience === audience) ?? [];
  const desired = rows.find((plan) => plan.code === selected && plan.code !== current.code);
  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!desired || mutation.isPending) return;
    mutation.mutate({ planCode: desired.code, note: note.trim() || undefined });
  }
  return (
    <AdminCard title={t('admin.planAssignment.title')} subtitle={t('admin.planAssignment.current', { plan: planName(t, current) })}>
      {plans.isPending && <p role="status">{t('common.loading')}</p>}
      {plans.isError && <ErrorState error={plans.error} onRetry={() => void plans.refetch()} />}
      {plans.isSuccess && (
        <form className="space-y-3" onSubmit={submit}>
          <label className="block space-y-1 text-sm font-medium">
            <span>{t('admin.planAssignment.select')}</span>
            <select className={adminControl} value={selected} disabled={mutation.isPending} onChange={(event) => setSelected(event.target.value)}>
              <option value="">{t('admin.planAssignment.placeholder')}</option>
              {rows.map((row) => <option key={row.id} value={row.code} disabled={row.code === current.code}>{planName(t, row)}</option>)}
            </select>
          </label>
          <label className="block space-y-1 text-sm font-medium">
            <span>{t('admin.planAssignment.note')}</span>
            <textarea className={adminControl} value={note} maxLength={500} disabled={mutation.isPending} onChange={(event) => setNote(event.target.value)} />
          </label>
          {mutation.isError && <ErrorState error={mutation.error} />}
          {mutation.isSuccess && <p role="status">{t('admin.planAssignment.saved')}</p>}
          <Button type="submit" disabled={!desired} loading={mutation.isPending}>{t('admin.planAssignment.apply')}</Button>
        </form>
      )}
    </AdminCard>
  );
}
