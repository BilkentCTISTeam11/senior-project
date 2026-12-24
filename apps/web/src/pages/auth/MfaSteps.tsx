import qrcode from 'qrcode-generator';
import { type FormEvent, type ReactNode, useEffect, useId, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { type TokenPair } from '../../api/client';
import { cleanCode, ticketLifetimeMs, useMfaEnrollConfirm, useMfaEnrollStart, useMfaVerify } from '../../auth/mfa.api';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { downloadTextFile } from '../../lib/downloadFile';
import { toErrorText } from '../../lib/errorText';

/** Inline SVG QR code of the otpauth:// link (qrcode-generator, MIT); one path, no innerHTML. */
function SetupQr({ value, label }: { value: string; label: string }) {
  const { size, path } = useMemo(() => {
    const code = qrcode(0, 'M');
    code.addData(value);
    code.make();
    const count = code.getModuleCount();
    const margin = 4;
    let d = '';
    for (let row = 0; row < count; row++)
      for (let col = 0; col < count; col++) if (code.isDark(row, col)) d += `M${col + margin} ${row + margin}h1v1h-1z`;
    return { size: count + margin * 2, path: d };
  }, [value]);
  return (
    <svg role="img" aria-label={label} data-testid="mfa-setup-qr" viewBox={`0 0 ${size} ${size}`} shapeRendering="crispEdges" className="mx-auto size-44 rounded-lg bg-white">
      <rect width={size} height={size} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  );
}

export interface MfaStepProps {
  ticket: string;
  onDone: (pair: TokenPair) => void;
  /** The step cannot go on (its time is up, too many wrong codes): the same person signs in again. */
  onRestart: () => void;
  /** Leave the step for another account. */
  onBack: () => void;
}

/** True once `ms` have passed since it (or `since`) was set; null: not counting. Compared with the clock every second, so a computer that slept is right at once. */
function useTimeUp(ms: number | null, since?: string): boolean {
  const [timeUp, setTimeUp] = useState(false);
  useEffect(() => {
    if (ms === null) return;
    const until = Date.now() + ms;
    const timer = setInterval(() => {
      if (Date.now() < until) return;
      setTimeUp(true);
      clearInterval(timer);
    }, 1000);
    return () => {
      clearInterval(timer);
      setTimeUp(false);
    };
  }, [ms, since]);
  return timeUp;
}

/** True once the ticket's time is up, counted from when this step received it. */
const useTicketTimeUp = (ticket: string) => useTimeUp(useMemo(() => ticketLifetimeMs(ticket), [ticket]), ticket);

/** The API client has no timeout: after this long without an answer the ways out come back. */
const SLOW_ANSWER_MS = 20_000;

/**
 * One signal per request, aborted when the step goes away. The answer carries the session cookie, so a late one must not only be
 * ignored: it would sign the first account in after the person left for another one.
 */
function useStepSignal(): () => AbortSignal {
  const current = useRef<AbortController | null>(null);
  useEffect(() => () => current.current?.abort(), []);
  return () => {
    current.current = new AbortController();
    return current.current.signal;
  };
}

/** Answers after which this ticket can never succeed. */
const ENDS_STEP = new Set(['MFA_TICKET_INVALID', 'MFA_TOO_MANY_ATTEMPTS', 'MFA_ENROLL_NOT_STARTED', 'MFA_ALREADY_ENABLED']);

/** The answer that ended the step. It stays the reason shown when the time runs out afterwards. */
const endingOf = (error: unknown) => (ENDS_STEP.has(toErrorCode(error) ?? '') ? error : null);

/** What goes into the authenticator app: the QR code, the same key to type by hand, and the field for the first code. */
export function MfaSetup({ setup, manual, code, onCode }: { setup: { secret: string; otpauthUri: string }; manual: string; code: string; onCode: (value: string) => void }) {
  const { t } = useTranslation();
  return (
    <>
      <SetupQr value={setup.otpauthUri} label={t('mfa.enroll.qrLabel')} />
      <p className="text-sm text-ink-700">{manual}</p>
      <p className="break-all rounded-xl bg-ink-50 p-3 text-center font-mono text-sm" data-testid="mfa-setup-key">
        {setup.secret.replace(/(.{4})/g, '$1 ').trim()}
      </p>
      <Field
        label={t('mfa.code.label')}
        inputMode="numeric"
        autoComplete="one-time-code"
        required
        maxLength={7}
        value={code}
        onChange={(e) => onCode(e.target.value)}
      />
    </>
  );
}

/** The recovery codes, seen only here: to write down, copy or download, then `onSaved`. */
export function MfaRecoveryCodes({ codes, title, body, saved, onSaved }: { codes: string[]; title: string; body: string; saved: string; onSaved: () => void }) {
  const { t } = useTranslation();
  const [copied, setCopied] = useState<boolean | null>(null);
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(codes.join('\n'));
      setCopied(true);
    } catch {
      setCopied(false);
    }
  };
  return (
    <div className="space-y-4" data-testid="mfa-recovery-codes">
      <div>
        <FocusedHeading>{title}</FocusedHeading>
        <p className="mt-1 text-sm text-ink-500">{body}</p>
      </div>
      <ol className="grid grid-cols-2 gap-2 rounded-xl bg-ink-50 p-4 font-mono text-sm">
        {codes.map((c) => (
          <li key={c}>{c}</li>
        ))}
      </ol>
      <div className="flex flex-wrap gap-2">
        <Button type="button" variant="secondary" size="sm" onClick={() => void copy()}>
          {t('mfa.recovery.copy')}
        </Button>
        <Button
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => downloadTextFile(`${t('mfa.recovery.file')}.txt`, `Renoda\r\n${codes.join('\r\n')}\r\n`, 'text/plain;charset=utf-8')}
        >
          {t('mfa.recovery.download')}
        </Button>
      </div>
      <p role="status" className="text-sm text-ink-700">
        {copied === null ? '' : t(copied ? 'mfa.recovery.copied' : 'mfa.recovery.copyFailed')}
      </p>
      <Button type="button" block onClick={onSaved}>
        {saved}
      </Button>
    </div>
  );
}

/** The heading of a view that replaces a form. It takes the focus, which would otherwise be lost with the form's button. */
export function FocusedHeading({ children }: { children: ReactNode }) {
  const ref = useRef<HTMLHeadingElement>(null);
  useEffect(() => ref.current?.focus(), []);
  return (
    <h1 ref={ref} tabIndex={-1} className="text-xl font-semibold tracking-tight outline-none">
      {children}
    </h1>
  );
}

/** GENEL-01: every code screen has a way out. Not while a code is being checked: the answer would arrive after the person left. */
function BackLink({ onBack, disabled }: { onBack: () => void; disabled?: boolean }) {
  const { t } = useTranslation();
  return (
    <button
      type="button"
      className="block text-sm text-ink-700 underline-offset-2 enabled:hover:underline disabled:cursor-not-allowed disabled:text-ink-300"
      disabled={disabled}
      onClick={onBack}
    >
      {t('mfa.otherAccount')}
    </button>
  );
}

/** No answer for a long time: what that may mean, and the way to start again without waiting. */
function SlowAnswer({ text, hint, onRestart }: { text: string; hint?: string; onRestart: () => void }) {
  const { t } = useTranslation();
  return (
    <>
      <Alert>{text}</Alert>
      {hint && <p className="text-sm text-ink-700">{hint}</p>}
      <Button type="button" variant="secondary" block onClick={onRestart}>
        {t('mfa.restart')}
      </Button>
    </>
  );
}

/** The step is over: why, and the way to start again. Time running out is nobody's mistake, so it is not shown as an error. */
function StepOver({ title, error, hint, onRestart, onBack }: { title: string; error: unknown; hint?: string } & Pick<MfaStepProps, 'onRestart' | 'onBack'>) {
  const { t } = useTranslation();
  const reason = useId();
  const expired = !error || toErrorCode(error) === 'MFA_TICKET_INVALID';
  return (
    <div className="space-y-4" data-testid="mfa-step-over">
      <h1 className="text-xl font-semibold tracking-tight">{title}</h1>
      <div id={reason} className="space-y-4">
        <Alert tone={expired ? 'info' : 'danger'}>{expired ? t('mfa.errors.MFA_TICKET_INVALID') : toErrorText(t, error, 'mfa')}</Alert>
        {hint && <p className="text-sm text-ink-700">{hint}</p>}
      </div>
      <Button type="button" block autoFocus aria-describedby={reason} onClick={onRestart}>
        {t('mfa.restart')}
      </Button>
      <BackLink onBack={onBack} />
    </div>
  );
}

/** M2: the code step after the password. A recovery code can be used instead. */
export function MfaCodeStep({ ticket, onDone, onRestart, onBack }: MfaStepProps) {
  const { t } = useTranslation();
  const verify = useMfaVerify();
  const [useRecovery, setUseRecovery] = useState(false);
  const [value, setValue] = useState('');
  const timeUp = useTicketTimeUp(ticket);
  const slow = useTimeUp(verify.isPending ? SLOW_ANSWER_MS : null);
  const newSignal = useStepSignal();

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    const signal = newSignal();
    const body = useRecovery ? { ticket, recoveryCode: value.trim() } : { ticket, code: cleanCode(value) };
    const pair = await verify.mutateAsync({ ...body, signal }).catch(() => null);
    if (pair && !signal.aborted) onDone(pair);
  };
  // A code on its way when the time ends may still be accepted: wait for the answer.
  const ended = endingOf(verify.error);
  if (!verify.isPending && (timeUp || ended))
    return <StepOver title={t('mfa.code.title')} error={ended} onRestart={onRestart} onBack={onBack} />;

  return (
    <form onSubmit={onSubmit} className="space-y-4" data-testid="mfa-code-step">
      <div>
        <h1 className="text-xl font-semibold tracking-tight">{t('mfa.code.title')}</h1>
        <p className="mt-1 text-sm text-ink-500">{useRecovery ? t('mfa.code.recoveryBody') : t('mfa.code.body')}</p>
      </div>
      {verify.isError && <Alert tone="danger">{toErrorText(t, verify.error, 'mfa')}</Alert>}
      <Field
        label={useRecovery ? t('mfa.code.recoveryLabel') : t('mfa.code.label')}
        inputMode={useRecovery ? 'text' : 'numeric'}
        autoComplete="one-time-code"
        autoFocus
        required
        maxLength={useRecovery ? 32 : 7}
        value={value}
        onChange={(e) => setValue(e.target.value)}
      />
      <Button type="submit" block loading={verify.isPending}>
        {t('mfa.code.submit')}
      </Button>
      {slow && <SlowAnswer text={t('mfa.slow')} onRestart={onRestart} />}
      <button
        type="button"
        className="text-left text-sm text-emerald-600 underline-offset-2 enabled:hover:underline disabled:cursor-not-allowed disabled:text-ink-300"
        disabled={verify.isPending}
        onClick={() => {
          setUseRecovery((v) => !v);
          setValue('');
          verify.reset();
        }}
      >
        {useRecovery ? t('mfa.code.useApp') : t('mfa.code.useRecovery')}
      </button>
      {useRecovery && <p className="text-sm text-ink-500">{t('mfa.code.lost')}</p>}
      <BackLink onBack={onBack} disabled={verify.isPending && !slow} />
    </form>
  );
}

/**
 * M2: first sign-in of an admin on the console: scan the QR code (or type the key) into an authenticator app, enter the first
 * code, then write the recovery codes down. Tokens are kept until "I saved them" so the codes are seen before the page moves on.
 */
export function MfaEnrollStep({ ticket, onDone, onRestart, onBack }: MfaStepProps) {
  const { t } = useTranslation();
  const start = useMfaEnrollStart();
  const confirm = useMfaEnrollConfirm();
  const [code, setCode] = useState('');
  const timeUp = useTicketTimeUp(ticket);
  const slow = useTimeUp(confirm.isPending ? SLOW_ANSWER_MS : null);
  const newSignal = useStepSignal();
  const { mutate: begin } = start;
  // Once per ticket: every start makes a new secret, so a second one (StrictMode, re-render) would replace the shown one.
  const started = useRef<string | null>(null);

  useEffect(() => {
    if (started.current === ticket) return;
    started.current = ticket;
    begin({ ticket });
  }, [begin, ticket]);

  if (confirm.data) {
    const { recoveryCodes, ...pair } = confirm.data;
    return (
      <MfaRecoveryCodes
        codes={recoveryCodes}
        title={t('mfa.recovery.title')}
        body={t('mfa.recovery.body')}
        saved={t('mfa.recovery.saved')}
        onSaved={() => onDone(pair)}
      />
    );
  }

  const onSubmit = async (e: FormEvent) => {
    e.preventDefault();
    await confirm.mutateAsync({ ticket, code: cleanCode(code), signal: newSignal() }).catch(() => null);
  };
  // Without a started set-up there is no code to enter, whatever stopped it.
  const ended = start.error ?? endingOf(confirm.error);
  // The answer to a confirm may have been lost: then the entry in the app is the right one and the recovery codes were never shown.
  const alreadyOn = toErrorCode(ended) === 'MFA_ALREADY_ENABLED';
  const hint = alreadyOn ? t('mfa.enroll.noCodes') : start.data ? `${t('mfa.enroll.oldEntry')} ${t('mfa.enroll.noCodes')}` : undefined;
  if (!confirm.isPending && (timeUp || ended))
    return (
      <StepOver
        title={t('mfa.enroll.title')}
        error={ended}
        hint={hint}
        onRestart={onRestart}
        onBack={onBack}
      />
    );

  return (
    <form onSubmit={onSubmit} className="space-y-4" data-testid="mfa-enroll-step">
      <div>
        <FocusedHeading>{t('mfa.enroll.title')}</FocusedHeading>
        <p className="mt-1 text-sm text-ink-500">{t('mfa.enroll.body')}</p>
      </div>
      {confirm.isError && <Alert tone="danger">{toErrorText(t, confirm.error, 'mfa')}</Alert>}
      {start.data && <MfaSetup setup={start.data} manual={t('mfa.enroll.manual')} code={code} onCode={setCode} />}
      <Button type="submit" block loading={start.isPending || confirm.isPending} disabled={!start.data}>
        {t('mfa.enroll.submit')}
      </Button>
      {slow && <SlowAnswer text={t('mfa.enroll.slow')} hint={t('mfa.enroll.oldEntry')} onRestart={onRestart} />}
      <BackLink onBack={onBack} disabled={confirm.isPending && !slow} />
    </form>
  );
}

function toErrorCode(error: unknown): string | undefined {
  return (error as { code?: string } | null)?.code;
}
