import { useQueryClient } from '@tanstack/react-query';
import { useNavigate } from 'react-router';
import { type TokenPair } from '../../api/client';
import { meQueryKey } from '../../auth/auth.api';
import { useAuthStore } from '../../auth/auth.store';
import { type LoginState } from '../../auth/loginState';
import { type MfaChallenge } from '../../auth/mfa.api';
import { RenodaLogo } from '../../components/brand/RenodaLogo';
import { MfaCodeStep, MfaEnrollStep } from './MfaSteps';

/**
 * GENEL-01: the second sign-in step right after an accepted invitation, in place of its form. The account (or membership) exists
 * by now and the invitation is used up, so every way out leads to the sign-in page, which says so.
 */
export function InviteMfaStep({ challenge, email, notice, home }: { challenge: MfaChallenge; email: string; notice: LoginState['notice']; home: '/admin' | '/vendor' }) {
  const navigate = useNavigate();
  const setTokens = useAuthStore((s) => s.setTokens);
  const qc = useQueryClient();
  const done = (pair: TokenPair) => {
    setTokens(pair);
    void qc.invalidateQueries({ queryKey: meQueryKey });
    void navigate(home, { replace: true });
  };
  const toLogin = (state: LoginState) => void navigate('/login', { replace: true, state });
  const Step = challenge.kind === 'code' ? MfaCodeStep : MfaEnrollStep;
  return (
    <div className="space-y-4">
      <RenodaLogo size="lg" className="mb-6 text-ink-950" />
      <Step ticket={challenge.ticket} onDone={done} onRestart={() => toLogin({ email, notice })} onBack={() => toLogin({ notice })} />
    </div>
  );
}
