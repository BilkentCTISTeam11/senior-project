import { type FormEvent, useEffect, useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api } from '../api/client';
import { Button } from '../components/ui/Button';
import { Field } from '../components/ui/Field';
import { toErrorText } from '../lib/errorText';
import { useStepUpStore } from './stepUp';

/**
 * M4: the browser's prompt for the fresh check (see auth/stepUp.ts). Mounted once at the root; it shows while a request waits
 * for it. Confirm calls POST /auth/step-up; the waiting request is retried once it succeeds. Cancel (or Escape) gives up and
 * the request fails with STEP_UP_REQUIRED.
 */
export function StepUpDialog() {
  const pending = useStepUpStore((s) => s.pending);
  if (!pending) return null;
  return <StepUpForm method={pending.method} />;
}

function StepUpForm({ method }: { method: 'totp' | 'password' }) {
  const { t } = useTranslation();
  const finish = useStepUpStore((s) => s.finish);
  const id = useId();
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>(null);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape' && !busy) finish(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [busy, finish]);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    if (busy || !value.trim()) return;
    setBusy(true);
    setError(null);
    try {
      await api('/auth/step-up', { method: 'POST', body: method === 'totp' ? { code: value.trim() } : { password: value } });
      finish(true);
    } catch (err) {
      setError(err);
      setValue('');
      setBusy(false);
    }
  };

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-ink-950/40 p-4">
      <form
        role="dialog"
        aria-modal="true"
        aria-labelledby={`${id}-title`}
        aria-describedby={`${id}-desc`}
        onSubmit={submit}
        className="w-full max-w-[420px] space-y-4 rounded-[14px] border border-ink-200 bg-white p-5 shadow-xl"
      >
        <h2 id={`${id}-title`} className="text-[17px] font-semibold text-ink-950">
          {t('stepUp.title')}
        </h2>
        <p id={`${id}-desc`} className="text-[13px] text-ink-500">
          {t(method === 'totp' ? 'stepUp.totpIntro' : 'stepUp.passwordIntro')}
        </p>
        <Field
          label={t(method === 'totp' ? 'stepUp.codeLabel' : 'stepUp.passwordLabel')}
          type={method === 'totp' ? 'text' : 'password'}
          inputMode={method === 'totp' ? 'numeric' : undefined}
          autoComplete={method === 'totp' ? 'one-time-code' : 'current-password'}
          pattern={method === 'totp' ? '\\d{6}' : undefined}
          maxLength={method === 'totp' ? 6 : 128}
          autoFocus
          value={value}
          onChange={(e) => setValue(e.target.value)}
          error={error ? toErrorText(t, error) : undefined}
        />
        <p className="text-xs text-ink-500">{t('stepUp.window')}</p>
        <div className="flex justify-end gap-2.5">
          <Button type="button" variant="secondary" onClick={() => finish(false)} disabled={busy}>
            {t('common.cancel')}
          </Button>
          <Button type="submit" loading={busy} disabled={!value.trim()}>
            {t('stepUp.confirm')}
          </Button>
        </div>
      </form>
    </div>
  );
}
