import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/cn';
import { useAdminMe } from '../access.api';

/** True for a read-only admin role (analyst): it sees every screen but changes nothing. */
export function useAdminReadOnly(): boolean {
  return useAdminMe().data?.readOnly ?? false;
}

/**
 * Wraps the controls that change something (decisions, edits, uploads). For a read-only role every button, field
 * and select inside is disabled by the browser (a disabled fieldset), with a hint on hover; reading controls such as
 * search, filters and paging stay outside it and keep working. `display: contents` keeps the layout untouched. The
 * API refuses the same calls anyway (403 ADMIN_AREA_FORBIDDEN); this only stops the clicks.
 */
export function AdminWrite({ children, className }: { children: ReactNode; className?: string }) {
  const { t } = useTranslation();
  const readOnly = useAdminReadOnly();
  return (
    <fieldset
      disabled={readOnly}
      title={readOnly ? t('admin.access.readOnlyHint') : undefined}
      className={cn('contents', className)}
    >
      {children}
    </fieldset>
  );
}
