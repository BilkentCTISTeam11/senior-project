import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { type AccountStatus } from '../../components/ui/StatusBadge';
import { NoticeBanner } from '../../components/ui/NoticeBanner';
import { Button } from '../../components/ui/Button';
import { useVendorAccess } from '../access';

/**
 * Route guard for the portal (client side; the API enforces the same rules). Renders `children` when the
 * account status is one of `statuses`; otherwise a "not available" state that explains the account status.
 */
export function VendorRoute({
  statuses,
  children,
}: {
  statuses: AccountStatus[];
  children: ReactNode;
}) {
  const { status } = useVendorAccess();
  const { t } = useTranslation();
  if (statuses.includes(status)) return <>{children}</>;
  return (
    <div className="mx-auto max-w-xl space-y-4 py-10">
      <NoticeBanner tone={status === 'PENDING' ? 'warning' : 'danger'}>
        {t(`vendorPortal.blocked.${status}`)}
      </NoticeBanner>
      <p className="text-sm text-ink-700">{t('vendorPortal.blocked.hint')}</p>
      <Link to="/vendor">
        <Button variant="secondary" size="sm">
          {t('vendorPortal.blocked.back')}
        </Button>
      </Link>
    </div>
  );
}
