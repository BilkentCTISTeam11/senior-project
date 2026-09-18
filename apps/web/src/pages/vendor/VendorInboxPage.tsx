import { useTranslation } from 'react-i18next';
import { useInquiries } from '../../messaging/messaging.api';
import { ThreadList } from '../messages/MessagesPage';

/** FR-VND-12: the vendor's inbox — designed to work from a phone (responsive web in the First Increment). */
export function VendorInboxPage() {
  const { t } = useTranslation();
  const threads = useInquiries('vendor');
  return (
    <section className="space-y-4">
      <h1 className="text-2xl font-semibold tracking-tight">{t('vendor.inquiries')}</h1>
      {threads.isPending && <p className="text-ink-500">{t('common.loading')}</p>}
      {threads.data && <ThreadList threads={threads.data} scope="vendor" basePath="/vendor/inbox" />}
    </section>
  );
}
