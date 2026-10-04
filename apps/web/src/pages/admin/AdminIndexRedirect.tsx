import { useTranslation } from 'react-i18next';
import { Navigate } from 'react-router';
import { useAdminMe } from '../../admin/access.api';
import { AdminCard } from '../../admin/components/AdminCard';
import { ErrorState } from '../../admin/components/StateViews';
import { adminTabs, navTarget } from '../../admin/nav';

/**
 * /admin opens on the first section the admin's role covers (A14). The overview (A09) ships in Faz 6; until then
 * a super admin lands on the vendor queue as before.
 */
export function AdminIndexRedirect() {
  const { t } = useTranslation();
  const me = useAdminMe();
  if (me.isPending) {
    return (
      <p className="text-ink-500" role="status">
        {t('common.loading')}
      </p>
    );
  }
  if (me.isError) {
    return (
      <AdminCard>
        <ErrorState error={me.error} onRetry={() => void me.refetch()} />
      </AdminCard>
    );
  }
  const first = adminTabs.map((tab) => navTarget(tab, me.data.areas)).find((to) => to && to !== '/admin');
  return <Navigate to={first ?? '/admin/audit-log'} replace />;
}
