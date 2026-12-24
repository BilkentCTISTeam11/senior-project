import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { isEmbedded } from '../../embed/host';
import { adminButton } from '../styles';
import { type AdminVendorDetail, type TwoStepAccount, useResetVendorMfa } from '../vendors.api';
import { AdminCard } from './AdminCard';
import { AdminWrite } from './AdminWrite';
import { DecisionModal } from './DecisionModal';

type Vendor = Pick<AdminVendorDetail, 'id' | 'contactPhone' | 'twoStepAccounts'>;

/**
 * GENEL-17: the people of a store who have two-step verification on, and its reset for one who lost it or whose code somebody else set
 * up. Nothing while the server does not offer the code to vendors, and not in the phone's panel (the route is refused there).
 */
export function VendorTwoStep({ vendor }: { vendor: Vendor }) {
  const { t } = useTranslation();
  const reset = useResetVendorMfa(vendor.id);
  const [account, setAccount] = useState<TwoStepAccount | null>(null);
  const [done, setDone] = useState<string | null>(null);
  // Stable: the dialog moves the focus again when its `onClose` changes.
  const close = useCallback(() => setAccount(null), []);
  const accounts = vendor.twoStepAccounts;
  if (!accounts || isEmbedded()) return null;
  return (
    <AdminCard title={t('admin.vendorTwoStep.title')} subtitle={t('admin.vendorTwoStep.subtitle')}>
      {done && (
        <p role="status" className="mb-3 text-[13px] text-ink-700">
          {t('admin.vendorTwoStep.done', { name: done })}
        </p>
      )}
      {accounts.length === 0 ? (
        <p className="text-[13px] text-ink-500">{t('admin.vendorTwoStep.none')}</p>
      ) : (
        <ul className="divide-y divide-ink-200 text-[13px]">
          {accounts.map((a) => (
            <li key={a.userId} className="flex flex-wrap items-center gap-3 py-3 first:pt-0 last:pb-0">
              <div className="min-w-0 flex-1 basis-[12rem]">
                <p className="font-semibold text-ink-950">
                  {a.name} · {t(`admin.vendorTwoStep.role.${a.role}`)}
                </p>
                <p className="break-all text-ink-500">{a.email}</p>
              </div>
              <AdminWrite>
                <Button
                  variant="secondary"
                  className={adminButton.secondary}
                  onClick={() => {
                    reset.reset();
                    setDone(null);
                    setAccount(a);
                  }}
                >
                  {t('admin.vendorTwoStep.reset')}
                </Button>
              </AdminWrite>
            </li>
          ))}
        </ul>
      )}
      {account && (
        <DecisionModal
          title={t('admin.vendorTwoStep.dialogTitle', { name: account.name })}
          description={t('admin.vendorTwoStep.dialogBody')}
          extra={
            <dl className="space-y-3 rounded-[10px] bg-ink-50 p-3.5 text-[13px] text-ink-700">
              <div>
                <dt className="font-semibold text-ink-950">{t('admin.vendorTwoStep.checkTitle')}</dt>
                <dd>{t('admin.vendorTwoStep.check', { phone: vendor.contactPhone || t('admin.vendorTwoStep.noPhone') })}</dd>
                {account.role === 'MEMBER' && <dd>{t('admin.vendorTwoStep.checkMember')}</dd>}
              </div>
              <div>
                <dt className="font-semibold text-ink-950">{t('admin.vendorTwoStep.stolenTitle')}</dt>
                <dd>{t('admin.vendorTwoStep.stolen')}</dd>
              </div>
            </dl>
          }
          noteLabel={t('admin.vendorTwoStep.reason')}
          confirmLabel={t('admin.vendorTwoStep.reset')}
          reasons={[]}
          pending={reset.isPending}
          error={reset.error}
          onClose={close}
          onConfirm={({ note }) =>
            reset.mutate(
              { userId: account.userId, reason: note },
              {
                onSuccess: () => {
                  setDone(account.name);
                  close();
                },
              },
            )
          }
        />
      )}
    </AdminCard>
  );
}
