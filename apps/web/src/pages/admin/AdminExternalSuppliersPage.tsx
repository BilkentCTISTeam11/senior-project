import { useTranslation } from 'react-i18next';
import { useAdminMe } from '../../admin/access.api';
import { type Paged, useAdminList } from '../../admin/api';
import { AdminPage } from '../../admin/components/AdminPage';
import { AdminTable, type Column } from '../../admin/components/AdminTable';
import { EmptyState } from '../../admin/components/StateViews';
import { SubNav } from '../../admin/components/SubNav';
import { vendorsNav } from '../../admin/nav';
import { adminButton } from '../../admin/styles';
import { apiDownload } from '../../api/client';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';

interface SupplierRow {
  supplierName: string;
  host: string | null;
  projectCount: number;
}
type SupplierPage = Paged<SupplierRow> & { minProjects: number; hiddenSuppliers: number };

/**
 * PRO-V1-8 (docs/tasks/pro/PRO-V1-8-external-products.md section 8): the off-platform suppliers designers use most, to invite them as
 * vendors. Names and sites are typed by designers: shown as text, never as a link.
 */
export function AdminExternalSuppliersPage() {
  const { t } = useTranslation();
  const me = useAdminMe();
  const list = useAdminList<SupplierRow>(['external-suppliers'], '/admin/external-suppliers');
  const first = list.query.data?.pages[0] as SupplierPage | undefined;
  const minProjects = first?.minProjects ?? 2;
  // Narrow first columns on phones: the count, the point of the list, stays in view in the wide shared table.
  const columns: Column<SupplierRow>[] = [
    {
      key: 'supplier',
      header: t('admin.externalSuppliers.columns.supplier'),
      className: 'w-[130px] md:w-[420px]',
      render: (r) => <span className="break-words font-semibold text-ink-950">{r.supplierName}</span>,
    },
    { key: 'host', header: t('admin.externalSuppliers.columns.host'), className: 'w-[110px] md:w-[320px]', render: (r) => <span className="break-all">{r.host ?? '—'}</span> },
    { key: 'projects', header: t('admin.externalSuppliers.columns.projects'), render: (r) => r.projectCount },
  ];
  return (
    <AdminPage
      title={t('admin.externalSuppliers.title')}
      description={t('admin.externalSuppliers.subtitle')}
      subNav={me.data?.externalProductsEnabled ? <SubNav items={vendorsNav} label={t('admin.nav.vendors')} /> : undefined}
      actions={
        <Button
          variant="secondary"
          className={adminButton.secondary}
          onClick={() => void apiDownload('/admin/external-suppliers/export.csv', 'renoda-platform-disi-tedarikciler.csv')}
        >
          {t('admin.externalSuppliers.export')}
        </Button>
      }
    >
      {me.data && !me.data.externalProductsEnabled && <Alert>{t('admin.externalSuppliers.off')}</Alert>}
      <AdminTable
        title={t('admin.externalSuppliers.listTitle')}
        list={list}
        columns={columns}
        rowKey={(r) => r.supplierName}
        empty={<EmptyState title={t('admin.externalSuppliers.empty', { min: minProjects })} hint={t('admin.externalSuppliers.emptyHint')} />}
      />
      {first !== undefined && first.hiddenSuppliers > 0 && (
        <p className="text-[13px] text-ink-500">{t('admin.externalSuppliers.hidden', { count: first.hiddenSuppliers, min: minProjects })}</p>
      )}
    </AdminPage>
  );
}
