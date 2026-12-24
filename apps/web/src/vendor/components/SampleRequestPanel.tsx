import { type RefObject, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isApiError } from '../../api/client';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { toErrorText } from '../../lib/errorText';
import type { SampleView } from '../../messaging/messaging.api';
import { useVendorAccess } from '../access';
import { useCloseSample, useSampleAddress } from '../inbox.api';

const ACTIONS = {
  SENT: { ask: 'askSent', yes: 'sentYes' },
  DECLINED: { ask: 'askDecline', yes: 'declineYes' },
} as const;

/**
 * PRO-V1-25 (docs/tasks/pro/PRO-V1-25-sample-requests.md, section 6): this seller's part of a sample request, above the messages. The
 * delivery address is asked for only on "Adresi göster" and leaves the page with the component that shows it.
 */
export function SampleRequestPanel({
  threadId,
  sample,
  headingRef,
}: {
  threadId: string;
  sample: SampleView;
  /** Gets the focus when the buttons that ended the request are gone, here or in the conversation above. */
  headingRef: RefObject<HTMLHeadingElement | null>;
}) {
  const { t, i18n } = useTranslation();
  const { canPublish } = useVendorAccess();
  const close = useCloseSample();
  const [showing, setShowing] = useState(false);
  const [asking, setAsking] = useState<keyof typeof ACTIONS | null>(null);
  const buttons = useRef<Partial<Record<keyof typeof ACTIONS, HTMLButtonElement | null>>>({});
  const date = (iso: string) => new Date(iso).toLocaleDateString(i18n.language);
  const open = sample.closedAt === null;
  const readable = open && canPublish && sample.hasAddress;

  return (
    <section
      aria-label={t('vendorInbox.sample.title')}
      className="max-h-[60%] space-y-2.5 overflow-y-auto border-b border-ink-200 bg-ink-50 px-4 py-3 text-[13px]"
      data-testid="sample-panel"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <h3 ref={headingRef} tabIndex={-1} className="font-semibold text-ink-950">
          {t('vendorInbox.sample.title')}
        </h3>
        <span
          className={cn(
            'rounded-full px-2 py-0.5 text-[11px] font-semibold',
            open
              ? 'bg-copper-100 text-ink-900'
              : sample.outcome === 'SENT'
                ? 'bg-emerald-100 text-emerald-700'
                : 'bg-ink-100 text-ink-700',
          )}
          data-testid="sample-state"
        >
          {t(`vendorInbox.sample.state.${sample.outcome ?? 'OPEN'}`)}
        </span>
        <span className="text-[11px] text-ink-500">
          {t('vendorInbox.sample.requestedAt', { date: date(sample.requestedAt) })}
        </span>
      </div>
      {/* At the top, where the focus goes: the panel may be scrolled. */}
      {close.isError && <Alert tone="danger">{toErrorText(t, close.error)}</Alert>}
      <SampleItems items={sample.items} />
      {!open && <p className="text-ink-500">{t('vendorInbox.sample.deleted')}</p>}
      {open && !readable && (
        <p className="text-ink-700">
          {t(canPublish ? 'vendorInbox.sample.unavailable' : 'vendorInbox.sample.notAllowed')}
        </p>
      )}
      {readable && showing && <Address threadId={threadId} expiresAt={date(sample.expiresAt)} />}
      {open && canPublish && (
        <div className="flex flex-wrap gap-2">
          {readable && (
            <Button
              size="sm"
              variant="secondary"
              aria-expanded={showing}
              onClick={() => setShowing(!showing)}
            >
              {t(showing ? 'vendorInbox.sample.hideAddress' : 'vendorInbox.sample.showAddress')}
            </Button>
          )}
          <Button
            ref={(node) => {
              buttons.current.SENT = node;
            }}
            size="sm"
            aria-expanded={asking === 'SENT'}
            onClick={() => setAsking('SENT')}
          >
            {t('vendorInbox.sample.sent')}
          </Button>
          <Button
            ref={(node) => {
              buttons.current.DECLINED = node;
            }}
            size="sm"
            variant="secondary"
            aria-expanded={asking === 'DECLINED'}
            onClick={() => setAsking('DECLINED')}
          >
            {t('vendorInbox.sample.decline')}
          </Button>
        </div>
      )}
      {open && canPublish && asking && (
        <Alert tone="danger">
          <p>{t(`vendorInbox.sample.${ACTIONS[asking].ask}`)}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button
              size="sm"
              variant={asking === 'SENT' ? 'primary' : 'danger'}
              loading={close.isPending}
              onClick={() =>
                close.mutate(
                  { id: threadId, outcome: asking },
                  {
                    onSettled: () => {
                      setAsking(null);
                      headingRef.current?.focus();
                    },
                  },
                )
              }
            >
              {t(`vendorInbox.sample.${ACTIONS[asking].yes}`)}
            </Button>
            <Button
              key={asking}
              autoFocus
              size="sm"
              variant="secondary"
              disabled={close.isPending}
              onClick={() => {
                setAsking(null);
                buttons.current[asking]?.focus();
              }}
            >
              {t('common.cancel')}
            </Button>
          </div>
        </Alert>
      )}
    </section>
  );
}

/** The samples asked from this seller, as they were named when the request was sent. */
export function SampleItems({ items }: { items: SampleView['items'] }) {
  const { t } = useTranslation();
  return (
    <ul className="space-y-0.5 text-ink-950" data-testid="sample-items">
      {items.map((item, index) => (
        <li key={index} className="break-words">
          {item.productName}
          {item.variantName && ` · ${item.variantName}`}
          {item.sku && (
            <span className="ml-2 text-[11px] text-ink-500">
              {t('vendorInbox.sample.sku', { sku: item.sku })}
            </span>
          )}
        </li>
      ))}
    </ul>
  );
}

function Address({ threadId, expiresAt }: { threadId: string; expiresAt: string }) {
  const { t } = useTranslation();
  const address = useSampleAddress(threadId);
  if (address.isFetching)
    return (
      <p role="status" className="text-ink-500">
        {t('common.loading')}
      </p>
    );
  if (address.isError || !address.data) {
    // Closed, expired or hidden since the conversation was loaded: a repeat would not bring it back.
    const gone = isApiError(address.error) && address.error.statusCode === 404;
    return (
      <Alert tone={gone ? 'info' : 'danger'}>
        {gone ? t('vendorInbox.sample.unavailable') : toErrorText(t, address.error)}
        {!gone && (
          <Button
            size="sm"
            variant="secondary"
            className="ml-2"
            onClick={() => void address.refetch()}
          >
            {t('common.retry')}
          </Button>
        )}
      </Alert>
    );
  }
  const { recipientName, addressLine, district, city, phone } = address.data;
  return (
    <div
      className="rounded-xl border border-ink-200 bg-white px-3 py-2"
      role="status"
      data-testid="sample-address"
    >
      <p className="text-[11px] font-semibold text-ink-500">{t('vendorInbox.sample.address')}</p>
      <address className="break-words not-italic text-ink-950">
        <span className="block font-semibold">{recipientName}</span>
        <span className="block">{addressLine}</span>
        <span className="block">{`${district} / ${city}`}</span>
        {phone && <span className="block">{phone}</span>}
      </address>
      <p className="mt-1 text-[11px] text-ink-500">
        {t('vendorInbox.sample.deletedOn', { date: expiresAt })}
      </p>
    </div>
  );
}
