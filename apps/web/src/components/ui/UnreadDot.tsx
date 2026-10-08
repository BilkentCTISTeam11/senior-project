import { useTranslation } from 'react-i18next';
import { cn } from '../../lib/cn';

/** Red dot on a navigation icon while there are unread messages; screen readers hear the count. */
export function UnreadDot({ count, className }: { count: number; className?: string }) {
  const { t } = useTranslation();
  if (count <= 0) return null;
  return (
    <span
      role="status"
      aria-label={t('notifications.unread', { count })}
      className={cn('absolute size-2.5 rounded-full bg-danger-600 ring-2 ring-white', className)}
    />
  );
}
