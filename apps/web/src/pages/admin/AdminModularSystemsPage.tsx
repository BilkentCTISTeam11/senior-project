import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate } from 'react-router';
import { AdminPage } from '../../admin/components/AdminPage';
import { AdminTable, type Column } from '../../admin/components/AdminTable';
import { AdminWrite } from '../../admin/components/AdminWrite';
import { EmptyState } from '../../admin/components/StateViews';
import { StatusChip } from '../../admin/components/StatusChip';
import { SubNav } from '../../admin/components/SubNav';
import { formatDate } from '../../admin/format';
import { STATUS_TONE } from '../../admin/modular/GeneralTab';
import { type VendorChoice, VendorPicker } from '../../admin/modular/VendorPicker';
import { type ModularListParams, type ModularStatus, type ModularSystemSummary, useModularSystems } from '../../admin/modular.api';
import { productsNav } from '../../admin/nav';
import { adminButton, adminControl } from '../../admin/styles';
import { Button } from '../../components/ui/Button';

const STATUSES: ModularStatus[] = ['DRAFT', 'ACTIVE', 'HIDDEN'];

/** MOD-2 §2: the modular systems list with status and vendor filters and the "Yeni sistem" action. */
export function AdminModularSystemsPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const [status, setStatus] = useState<ModularStatus | ''>('');
  const [vendor, setVendor] = useState<VendorChoice | null>(null);
  const params = useMemo<ModularListParams>(() => ({ status: status || undefined, vendorId: vendor?.id }), [status, vendor]);
  const list = useModularSystems(params);
  const columns: Column<ModularSystemSummary>[] = [
    {
      key: 'name',
      header: t('admin.modular.list.name'),
      className: 'w-[260px]',
      render: (s) => (
        <Link to={`/admin/modular-systems/${s.id}`} className="font-semibold text-ink-950 hover:underline">
          {s.name}
        </Link>
      ),
    },
    { key: 'vendor', header: t('admin.modular.list.vendor'), className: 'w-[160px]', render: (s) => <span className="text-sm" data-testid="modular-vendor-name">{s.vendorName}</span> },
    { key: 'status', header: t('admin.modular.list.status'), className: 'w-[130px]', render: (s) => <StatusChip tone={STATUS_TONE[s.status]}>{t(`admin.modular.status.${s.status}`)}</StatusChip> },
    { key: 'rev', header: t('admin.modular.list.revisions'), className: 'w-[170px]', render: (s) => `${s.currentRev ?? '—'} / ${s.publishedRev ?? '—'}` },
    { key: 'mapping', header: t('admin.modular.list.mappings'), className: 'w-[110px]', render: (s) => s.mappingCount },
    { key: 'updated', header: t('admin.modular.list.updated'), render: (s) => formatDate(s.updatedAt) },
  ];
  return (
    <AdminPage
      title={t('admin.modular.title')}
      description={t('admin.modular.subtitle')}
      subNav={<SubNav items={productsNav} label={t('admin.nav.products')} />}
      actions={
        <AdminWrite>
          <Button variant="primary" className={adminButton.primary} onClick={() => navigate('/admin/modular-systems/new')}>
            {t('admin.modular.new')}
          </Button>
        </AdminWrite>
      }
    >
      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1">
          <span className="block text-[11px] font-semibold text-ink-500">{t('admin.modular.list.status')}</span>
          <select className={`${adminControl} w-[170px]`} value={status} onChange={(e) => setStatus(e.target.value as ModularStatus | '')} aria-label={t('admin.modular.list.status')}>
            <option value="">{t('admin.modular.list.allStatuses')}</option>
            {STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(`admin.modular.status.${s}`)}
              </option>
            ))}
          </select>
        </label>
        <div className="w-[260px] space-y-1">
          <span className="block text-[11px] font-semibold text-ink-500">{t('admin.modular.list.vendor')}</span>
          <VendorPicker value={vendor} onChange={setVendor} />
        </div>
      </div>
      <AdminTable
        title={t('admin.modular.title')}
        list={list}
        columns={columns}
        rowKey={(s) => s.id}
        empty={<EmptyState title={t('admin.modular.list.empty')} hint={t('admin.modular.list.emptyHint')} />}
      />
    </AdminPage>
  );
}
