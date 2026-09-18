import { useTranslation } from 'react-i18next';
import { useInquiries } from '../../messaging/messaging.api';
import { MessagingShell } from '../messages/MessagesPage';

/** Screen 38 — Vendor Portal · Inbox [FR-VND-12]: the same list + thread shell as the end-user Messages. */
export function VendorInboxPage() {
  const { t } = useTranslation();
  const threads = useInquiries('vendor');
  return (
    <MessagingShell
      title={t('vendor.inbox')}
      threads={threads.data}
      scope="vendor"
      basePath="/vendor/inbox"
      loading={threads.isPending}
    />
  );
}
