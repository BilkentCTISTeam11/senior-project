/**
 * M4 (docs/architecture/mobile-admin-vendor-access.md O5): the fresh check before a risky action. When the API answers
 * 403 STEP_UP_REQUIRED, api/client.ts calls {@link requestStepUp} and retries the request once if it resolves true.
 * - In the browser: the {@link StepUpDialog} (mounted once at the root) asks for the code or the password and calls
 *   POST /auth/step-up.
 * - Embedded in the app: the page never sees the code. It sends `auth/stepUp` and the app asks in its own prompt
 *   (embed/bootstrap.ts requestHostStepUp).
 * Concurrent requests share one prompt.
 */
import { create } from 'zustand';
import { hostSupportsStepUp, requestHostStepUp } from '../embed/bootstrap';
import { isEmbedded } from '../embed/host';

export type StepUpMethod = 'totp' | 'password';

interface StepUpState {
  /** The open prompt (browser only), or null. */
  pending: { method: StepUpMethod } | null;
  /** Settles the waiting {@link requestStepUp} (true: passed, retry; false: cancelled). */
  resolve: ((ok: boolean) => void) | null;
  finish: (ok: boolean) => void;
}

export const useStepUpStore = create<StepUpState>((set, get) => ({
  pending: null,
  resolve: null,
  finish: (ok) => {
    const resolve = get().resolve;
    set({ pending: null, resolve: null });
    resolve?.(ok);
  },
}));

let inFlight: Promise<boolean> | null = null;

export const methodOf = (details: unknown): StepUpMethod =>
  typeof details === 'object' && details !== null && (details as { method?: unknown }).method === 'totp' ? 'totp' : 'password';

/** Resolves true once the session passed the check (retry the request), false when cancelled or impossible. */
export function requestStepUp(method: StepUpMethod): Promise<boolean> {
  if (!inFlight) {
    inFlight = (async () => {
      try {
        if (isEmbedded()) return hostSupportsStepUp() ? await requestHostStepUp(method) : false;
        return await new Promise<boolean>((resolve) => useStepUpStore.setState({ pending: { method }, resolve }));
      } finally {
        inFlight = null;
      }
    })();
  }
  return inFlight;
}

/** Tests only. */
export function resetStepUpForTests(): void {
  inFlight = null;
  useStepUpStore.setState({ pending: null, resolve: null });
}
