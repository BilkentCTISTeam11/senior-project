import { quotaParams, quotaUsage } from '@keyif/api-client';
import { useEffect, useRef, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation } from 'react-router';
import { isApiError } from '../api/client';
import { toErrorText } from '../lib/errorText';
import { Alert } from './ui/Alert';

type FullQuota = 'rooms' | 'designs' | 'placementsPerRoom' | 'placementsTotal' | 'other';

function fullQuota(details: { action?: unknown; scope?: unknown } | undefined, hasNumbers: boolean): FullQuota {
  if (details?.action === 'room.create') return 'rooms';
  if (details?.action === 'design.create') return 'designs';
  if (details?.action === 'design.place' && hasNumbers) return details.scope === 'perRoom' ? 'placementsPerRoom' : 'placementsTotal';
  return 'other';
}

/**
 * A failed create or copy in the page's danger alert. QUOTA_EXCEEDED says what is full, with the numbers the API sent, and
 * what can be done now; the plans page is a link the person may choose, never a redirect, and it is told where to lead back
 * to. `children` (what happened to the person's work) shows only with that message. Any other error reads as `toErrorText`.
 */
export function SaveErrorAlert({ error, className, children }: { error: unknown; className?: string; children?: ReactNode }) {
  const { t } = useTranslation();
  const { pathname, search } = useLocation();
  // The button that failed can be far below the alert (a phone, a long list): the answer must not go unseen.
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => { box.current?.scrollIntoView?.({ block: 'center' }); }, [error]);
  if (!isApiError(error) || error.code !== 'QUOTA_EXCEEDED')
    return <div ref={box} className={className}><Alert tone="danger">{toErrorText(t, error)}</Alert></div>;

  const params = quotaParams(error.details);
  const usage = quotaUsage(params);
  // My Rooms continues with the product (or the module group) the person was placing; it validates both itself.
  const intent = new URLSearchParams();
  for (const [key, value] of new URLSearchParams(search)) if (key === 'place' || key === 'compose') intent.set(key, value);
  const full = fullQuota(error.details as { action?: unknown; scope?: unknown } | undefined, Boolean(usage));
  return (
    <div ref={box} className={className}><Alert tone="danger">
      <p>
        <strong className="font-semibold">
          {t(`quota.full.${full}`, { ...usage, usage: usage ? ` (${usage.used} / ${usage.limit})` : '' })}
        </strong>{' '}
        {t(`quota.next.${full}`)}
      </p>
      {children}
      <p className="mt-2 flex flex-wrap gap-x-4 gap-y-1">
        {pathname !== '/rooms' && <Link to={{ pathname: '/rooms', search: intent.toString() }} className="underline">{t('quota.myRooms')}</Link>}
        <Link to="/plans" state={{ ...params, returnTo: pathname + search }} className="underline">{t('quota.plans')}</Link>
      </p>
    </Alert></div>
  );
}
