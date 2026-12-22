import { useTranslation } from 'react-i18next';
import { isApiError } from '../api/client';
import { Alert } from '../components/ui/Alert';
import { isOtherHost } from '../surface/crossSurface';
import { currentSurface, type Surface, surfaceUrl } from '../surface/surface';

/** The API answers `403 WRONG_SURFACE` when the password was right but the account belongs on another host (3.2, P3a). */
export function isWrongSurface(error: unknown): boolean {
  return isApiError(error) && error.code === 'WRONG_SURFACE';
}

/**
 * Where a wrong-surface account signs in instead. Taken from the page's own surface (a vendor on the consumer host goes
 * to partner, a buyer on the partner host goes to consumer), so it does not depend on what `details.surface` means; the
 * detail is only used where the page's surface says nothing (`all`, `app`). Never an admin link: that host is not named.
 */
export function wrongSurfaceTarget(error: unknown, here: Surface = currentSurface()): 'partner' | 'consumer' | null {
  if (here === 'consumer') return 'partner';
  if (here === 'partner') return 'consumer';
  if (here === 'admin') return null;
  const detail = isApiError(error) ? (error.details as { surface?: unknown } | undefined)?.surface : undefined;
  return detail === 'partner' || detail === 'consumer' ? detail : null;
}

/** "This is a vendor account; vendors sign in here", with a link to the right host's sign-in page. */
export function WrongSurfaceNotice({ target }: { target: 'partner' | 'consumer' | null }) {
  const { t } = useTranslation();
  const href = target ? surfaceUrl(target, '/login') : null;
  return (
    <Alert tone="danger">
      <span data-testid="wrong-surface">
        {target === 'partner'
          ? t('partner.wrongSurface.vendorAccount')
          : target === 'consumer'
            ? t('partner.wrongSurface.buyerAccount')
            : t('apiErrors.WRONG_SURFACE')}
      </span>
      {href && isOtherHost(href) && (
        <>
          {' '}
          <a href={href} className="font-semibold underline">
            {target === 'partner' ? t('partner.wrongSurface.toVendorLogin') : t('partner.wrongSurface.toBuyerLogin')}
          </a>
        </>
      )}
    </Alert>
  );
}
