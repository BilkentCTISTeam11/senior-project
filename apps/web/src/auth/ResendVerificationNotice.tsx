import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { ApiError } from '../api/client';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { useResendVerification } from './auth.api';

/** The API allows three resends a minute; one per minute here keeps a person well inside that (same as mobile). */
export const RESEND_COOLDOWN_MS = 60_000;

type Outcome = 'sent' | 'throttled' | 'error' | null;

/**
 * FR-ACC-01: the "not verified yet" notice on the profile, with a button that sends the verification e-mail again (for
 * accounts whose first mail never arrived). Mirrors the mobile profile: a 60 s cooldown after every press, and a separate
 * message when the API answers 429.
 */
export function ResendVerificationNotice() {
  const { t } = useTranslation();
  const resend = useResendVerification();
  const [outcome, setOutcome] = useState<Outcome>(null);
  const [seconds, setSeconds] = useState(0);
  const until = useRef(0);

  useEffect(() => {
    if (seconds <= 0) return;
    const timer = setInterval(() => setSeconds(Math.max(0, Math.ceil((until.current - Date.now()) / 1000))), 1000);
    return () => clearInterval(timer);
  }, [seconds]);

  function onResend() {
    if (resend.isPending || Date.now() < until.current) return;
    until.current = Date.now() + RESEND_COOLDOWN_MS;
    setSeconds(Math.ceil(RESEND_COOLDOWN_MS / 1000));
    setOutcome(null);
    resend.mutate(undefined, {
      onSuccess: () => setOutcome('sent'),
      onError: (error) =>
        setOutcome(error instanceof ApiError && (error.statusCode === 429 || error.code === 'THROTTLED') ? 'throttled' : 'error'),
    });
  }

  return (
    <Alert tone="warning" className="space-y-3">
      <p>{t('profile.verifyPending')}</p>
      <Button type="button" size="sm" variant="secondary" loading={resend.isPending} disabled={seconds > 0} onClick={onResend}>
        {seconds > 0 ? t('profile.resendIn', { seconds }) : t('profile.resendVerification')}
      </Button>
      {outcome && (
        <p role={outcome === 'sent' ? 'status' : 'alert'} className={outcome === 'sent' ? 'text-success-600' : 'text-danger-600'}>
          {outcome === 'sent'
            ? t('profile.verificationResent')
            : outcome === 'throttled'
              ? t('profile.verificationThrottled')
              : t('common.error')}
        </p>
      )}
    </Alert>
  );
}
