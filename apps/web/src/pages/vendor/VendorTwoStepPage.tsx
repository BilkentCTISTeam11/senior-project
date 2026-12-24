import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, Navigate, useBlocker, useNavigate } from 'react-router';
import { cleanCode, useMfaStatus, useMyMfaEnrollConfirm, useMyMfaEnrollStart } from '../../auth/mfa.api';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { isEmbedded } from '../../embed/host';
import { toErrorText } from '../../lib/errorText';
import { FocusedHeading, MfaRecoveryCodes, MfaSetup } from '../auth/MfaSteps';

const SETTINGS = '/vendor/settings';

/**
 * GENEL-12 (z8tj1j2xb0): a vendor sets the sign-in code up from the settings: password, QR code and first code, recovery codes. The
 * screens are the ones of the sign-in (MfaSteps); here a session stands behind them instead of a ticket. There is no way to switch it
 * off or to make new recovery codes: the API has none.
 */
export function VendorTwoStepPage() {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const status = useMfaStatus();
  const start = useMyMfaEnrollStart();
  const confirm = useMyMfaEnrollConfirm();
  const [password, setPassword] = useState('');
  const [code, setCode] = useState('');

  // The recovery codes are shown once: from the moment the code is sent until they are saved, leaving asks first.
  const saved = useRef(false);
  const leaving = useLeaveGuard(confirm.isPending || !!confirm.data, saved);

  if (confirm.data)
    return (
      <Frame>
        {leaving}
        <MfaRecoveryCodes
          codes={confirm.data.recoveryCodes}
          title={t('vendorTwoStep.recoveryTitle')}
          body={t('vendorTwoStep.recoveryBody')}
          saved={t('vendorTwoStep.saved')}
          onSaved={() => {
            saved.current = true;
            void navigate(SETTINGS);
          }}
        />
      </Frame>
    );
  if (status.isPending) return <p className="text-sm text-ink-500">{t('common.loading')}</p>;
  if (!status.data)
    return (
      <Frame>
        <Alert tone="danger">{t('common.error')}</Alert>
        <Button variant="secondary" size="sm" onClick={() => void status.refetch()}>
          {t('common.retry')}
        </Button>
      </Frame>
    );
  // Inside the phone app the app holds the session, and the set-up would replace it behind the app's back.
  if (status.data.mode === 'off' || isEmbedded()) return <Navigate to={SETTINGS} replace />;
  if (status.data.enabled)
    return (
      <Frame>
        <FocusedHeading>{t('vendorTwoStep.title')}</FocusedHeading>
        <Alert tone="success">{t('vendorTwoStep.isOn')}</Alert>
        {confirm.isError ? (
          <Alert tone="warning">{t('vendorTwoStep.codesNotShown')}</Alert>
        ) : (
          <p className="text-sm text-ink-700">{t('vendorTwoStep.lost')}</p>
        )}
        <BackToSettings />
      </Frame>
    );

  const step = start.data ? confirm : start;
  const onSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (start.data) confirm.mutate({ code: cleanCode(code) });
    else start.mutate({ password }, { onSuccess: () => setPassword('') });
  };
  return (
    <Frame>
      <form onSubmit={onSubmit} className="space-y-4">
        <div>
          <FocusedHeading key={start.data ? 'setup' : 'password'}>{t('vendorTwoStep.title')}</FocusedHeading>
          <p className="mt-1 text-sm text-ink-500">{t(start.data ? 'vendorTwoStep.scan' : 'vendorTwoStep.intro')}</p>
        </div>
        {step.isError && <Alert tone="danger">{toErrorText(t, step.error, 'vendorTwoStep')}</Alert>}
        {start.data ? (
          <MfaSetup setup={start.data} manual={t('vendorTwoStep.manual')} code={code} onCode={setCode} />
        ) : (
          <>
            <ul className="list-disc space-y-1 rounded-xl bg-ink-50 py-3 pl-8 pr-4 text-sm text-ink-700">
              <li>{t('vendorTwoStep.beforeApp')}</li>
              <li>{t('vendorTwoStep.beforeOff')}</li>
              <li>{t('vendorTwoStep.beforeSessions')}</li>
            </ul>
            <Field
              label={t('settings.currentPassword')}
              type="password"
              autoComplete="current-password"
              required
              maxLength={128}
              value={password}
              onChange={(e) => setPassword(e.target.value)}
            />
          </>
        )}
        {leaving}
        <Button type="submit" block loading={step.isPending}>
          {t(start.data ? 'mfa.enroll.submit' : 'vendorTwoStep.start')}
        </Button>
        <BackToSettings />
      </form>
    </Frame>
  );
}

/** While `active`, closing the tab and following a link ask first; returns the question when a link was followed. `passed` lets one through. */
function useLeaveGuard(active: boolean, passed: { readonly current: boolean }): ReactNode {
  const { t } = useTranslation();
  const blocker = useBlocker(() => active && !passed.current);
  const asked = blocker.state === 'blocked';
  useEffect(() => {
    if (!active) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [active]);
  useEffect(() => {
    if (asked && !active) blocker.reset();
  }, [asked, active, blocker]);
  if (!asked || !active) return null;
  return (
    <div className="space-y-2">
      <Alert tone="warning">{t('vendorTwoStep.leave.body')}</Alert>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" autoFocus onClick={() => blocker.reset()}>
          {t('vendorTwoStep.leave.stay')}
        </Button>
        <Button type="button" size="sm" variant="secondary" onClick={() => blocker.proceed()}>
          {t('vendorTwoStep.leave.go')}
        </Button>
      </div>
    </div>
  );
}

const Frame = ({ children }: { children: ReactNode }) => (
  <div className="mx-auto max-w-[440px] space-y-4 rounded-xl border border-ink-200 bg-white p-5 md:mt-10">{children}</div>
);

function BackToSettings() {
  const { t } = useTranslation();
  return (
    <Link to={SETTINGS} className="block text-sm text-ink-700 underline-offset-2 hover:underline">
      {t('common.back')}
    </Link>
  );
}
