import { type TFunction } from 'i18next';
import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { isApiError } from '../../api/client';
import { Button } from '../../components/ui/Button';
import { isEmbedded } from '../../embed/host';
import { cn } from '../../lib/cn';
import { useAdminMe } from '../access.api';
import { formatDateTime } from '../format';
import { adminButton, adminControl } from '../styles';
import { type AdminVendorDetail, useChangeVendorCredits, useVendorCredits, type VendorCreditEntry, type VendorCredits as Credits, type VendorCreditsInput } from '../vendors.api';
import { AdminCard, Fact } from './AdminCard';
import { DecisionModal } from './DecisionModal';
import { ErrorState } from './StateViews';

const PAGE = 20;
/** The API's limit on the reason (`VendorCreditsActionDto`). */
const REASON_MAX = 200;
const KINDS: readonly string[] = [
  'plan', 'refund', 'admin', 'admin_takeback', 'product_scan', 'image_to_3d', 'photo_model_fast', 'photo_model_detailed', 'photo_model_revision',
];

type Vendor = Pick<AdminVendorDetail, 'id' | 'companyName' | 'status' | 'isPlatform'>;

/**
 * OC-36 (owner, 2026-12-22): a vendor's scan credits on its account page. Read by an admin whose role covers `settings` (the
 * route's area; not on the phone); given and taken back by a SUPER_ADMIN only. The server checks both again.
 */
export function VendorCredits({ vendor }: { vendor: Vendor }) {
  const { t, i18n } = useTranslation();
  const admin = useAdminMe();
  const readable = !isEmbedded() && Boolean(admin.data?.areas.includes('settings'));
  const writable = readable && admin.data?.role === 'SUPER_ADMIN' && !admin.data.readOnly && !vendor.isPlatform;
  const credits = useVendorCredits(vendor.id, readable);
  const [action, setAction] = useState<VendorCreditsInput['action'] | null>(null);
  // Stable: the dialog moves the focus again when its `onClose` changes.
  const close = useCallback(() => setAction(null), []);
  if (!readable) return null;
  const data = credits.data;
  const approved = vendor.status === 'APPROVED';
  const number = (value: number) => value.toLocaleString(i18n.language);
  return (
    <AdminCard
      title={t('admin.vendorCredits.title')}
      subtitle={t('admin.vendorCredits.subtitle')}
      actions={
        writable && data && (
          <div className="flex flex-wrap gap-2.5">
            <Button className={adminButton.primary} disabled={!approved} onClick={() => setAction('grants')}>
              {t('admin.vendorCredits.give')}
            </Button>
            <Button variant="secondary" className={adminButton.secondary} disabled={data.granted === 0} onClick={() => setAction('take-backs')}>
              {t('admin.vendorCredits.takeBack')}
            </Button>
          </div>
        )
      }
    >
      {credits.isPending ? (
        <p role="status" className="text-ink-500">{t('common.loading')}</p>
      ) : !data ? (
        <ErrorState error={credits.error} onRetry={() => void credits.refetch()} />
      ) : (
        <div className="space-y-5">
          <dl className="grid grid-cols-1 gap-4 sm:grid-cols-3" data-testid="vendor-credits-totals">
            <Fact label={t('admin.vendorCredits.balance')} value={<span className="text-2xl font-semibold">{number(data.balance)}</span>} />
            <Fact label={t('admin.vendorCredits.plan')} value={number(data.plan)} />
            <Fact label={t('admin.vendorCredits.granted')} value={number(data.granted)} />
          </dl>
          {writable && !approved && <p className="text-[13px] text-ink-500">{t('admin.vendorCredits.notApproved')}</p>}
          <CreditHistory entries={data.history} />
        </div>
      )}
      {writable && data && action && <CreditsDialog key={action} vendor={vendor} action={action} credits={data} onClose={close} />}
    </AdminCard>
  );
}

function whoOf(t: TFunction, entry: VendorCreditEntry): string {
  if (entry.actorName) return entry.actorName;
  if (entry.kind === 'plan' || entry.kind === 'refund') return t('admin.vendorCredits.history.automatic');
  // An admin's entry whose account is gone has no name; the rest is work the store started.
  return entry.kind === 'admin' || entry.kind === 'admin_takeback' ? '—' : t('admin.vendorCredits.history.store');
}

function CreditHistory({ entries }: { entries: readonly VendorCreditEntry[] }) {
  const { t, i18n } = useTranslation();
  const [shown, setShown] = useState(PAGE);
  const titleId = useId();
  const amount = new Intl.NumberFormat(i18n.language, { signDisplay: 'always' });
  return (
    <div>
      <h3 id={titleId} className="mb-3 text-sm font-semibold text-ink-950">{t('admin.vendorCredits.history.title')}</h3>
      {entries.length === 0 ? (
        <p className="text-[13px] text-ink-500">{t('admin.vendorCredits.history.empty')}</p>
      ) : (
        // Focusable, so the keyboard can scroll it on a narrow window.
        <div className="overflow-x-auto" role="region" aria-labelledby={titleId} tabIndex={0}>
          <table className="w-full min-w-[760px] text-left text-[13px] text-ink-700" data-testid="vendor-credits-history">
            <thead className="bg-ink-100 text-xs text-ink-500">
              <tr>
                {(['date', 'who', 'what', 'amount', 'refunded', 'reason', 'product'] as const).map((column) => (
                  <th key={column} scope="col" className={cn('px-3 py-2 font-semibold', column === 'amount' && 'text-right')}>
                    {t(`admin.vendorCredits.history.${column}`)}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody className="divide-y divide-ink-200">
              {entries.slice(0, shown).map((entry) => (
                <tr key={entry.id} className="align-top">
                  <td className="whitespace-nowrap px-3 py-2.5">{formatDateTime(entry.at, i18n.language)}</td>
                  <td className="px-3 py-2.5">{whoOf(t, entry)}</td>
                  <td className="px-3 py-2.5">{t(`admin.vendorCredits.kind.${KINDS.includes(entry.kind) ? entry.kind : 'other'}`)}</td>
                  <td className="whitespace-nowrap px-3 py-2.5 text-right font-semibold tabular-nums text-ink-950">{amount.format(entry.amount)}</td>
                  <td className="px-3 py-2.5">{entry.refunded ? t('admin.vendorCredits.history.givenBack') : '—'}</td>
                  <td className="px-3 py-2.5 [overflow-wrap:anywhere]">{entry.reason ?? '—'}</td>
                  <td className="px-3 py-2.5">
                    {entry.productId ? (
                      <Link to={`/admin/products/${entry.productId}`} className="font-semibold text-copper-600 hover:underline">
                        {entry.productName ?? entry.productId}
                      </Link>
                    ) : '—'}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {entries.length > shown && (
        <Button variant="secondary" className={cn(adminButton.secondary, 'mt-3')} onClick={() => setShown((count) => count + PAGE)}>
          {t('admin.table.loadMore', { shown, total: entries.length })}
        </Button>
      )}
    </div>
  );
}

const OWN_ERRORS: readonly string[] = ['VENDOR_NOT_APPROVED', 'SCAN_TAKEBACK_TOO_MUCH', 'SCAN_OPERATION_CONFLICT', 'PLATFORM_VENDOR_LOCKED', 'VALIDATION_FAILED'];

/** The refusal in words; null leaves it to the dialog's own reading of the code. */
function creditsErrorText(t: TFunction, error: unknown, granted: number): string | null {
  if (!isApiError(error)) return null;
  if (error.code === 'STEP_UP_REQUIRED') return t('apiErrors.STEP_UP_REQUIRED');
  if (!OWN_ERRORS.includes(error.code)) return null;
  const available = (error.details as { available?: unknown } | null | undefined)?.available;
  return t(`admin.vendorCredits.errors.${error.code}`, { available: typeof available === 'number' ? available : granted });
}

/** One give or take back. The key is made when the dialog opens and sent again on a retry, so an action counts once. */
function CreditsDialog({ vendor, action, credits, onClose }: { vendor: Vendor; action: VendorCreditsInput['action']; credits: Credits; onClose: () => void }) {
  const { t } = useTranslation();
  const change = useChangeVendorCredits(vendor.id);
  const [key] = useState(() => crypto.randomUUID());
  const [raw, setRaw] = useState('');
  const [tried, setTried] = useState(false);
  const sending = useRef(false);
  const input = useRef<HTMLInputElement>(null);
  const id = useId();
  // After the dialog's own effect, which puts the focus on the reason.
  useEffect(() => input.current?.focus(), []);
  const give = action === 'grants';
  const max = give ? credits.maxPerAction : Math.min(credits.granted, credits.maxPerAction);
  const amount = /^\d{1,9}$/.test(raw.trim()) ? Number(raw.trim()) : null;
  const valid = amount !== null && amount >= 1 && amount <= max;
  const invalid = !valid && (tried || raw.trim() !== '');
  const text = give ? 'give' : 'takeBack';
  return (
    <DecisionModal
      title={t(`admin.vendorCredits.form.${text}Title`, { name: vendor.companyName })}
      description={t(`admin.vendorCredits.form.${text}Body`)}
      confirmLabel={t(`admin.vendorCredits.${text}`)}
      tone={give ? 'primary' : 'danger'}
      reasons={[]}
      noteLabel={t('admin.vendorCredits.form.reason')}
      noteMaxLength={REASON_MAX}
      extra={
        <div className="space-y-[7px]">
          <label htmlFor={`${id}-amount`} className="block text-xs font-semibold text-ink-700">{t('admin.vendorCredits.form.amount')}</label>
          <input
            ref={input}
            id={`${id}-amount`}
            type="text"
            inputMode="numeric"
            autoComplete="off"
            value={raw}
            disabled={change.isPending}
            aria-invalid={invalid || undefined}
            aria-describedby={`${id}-hint`}
            onChange={(event) => setRaw(event.target.value)}
            className={cn(adminControl, invalid && 'border-danger-600')}
          />
          <p id={`${id}-hint`} className={cn('text-xs', invalid ? 'text-danger-600' : 'text-ink-500')}>{t('admin.vendorCredits.form.amountInvalid', { max })}</p>
        </div>
      }
      pending={change.isPending}
      error={change.error}
      errorText={creditsErrorText(t, change.error, credits.granted)}
      onClose={onClose}
      onConfirm={({ note }) => {
        setTried(true);
        // The guard holds from the first click, before a render can disable the button.
        if (!valid || sending.current) return;
        sending.current = true;
        change.mutate({ action, amount, reason: note, key }, { onSuccess: onClose, onSettled: () => { sending.current = false; } });
      }}
    />
  );
}
