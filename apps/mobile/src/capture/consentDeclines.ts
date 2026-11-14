import { create } from 'zustand';
import { useSession } from '../auth/session';

/** Declined cards stay closed for this app process only (nothing is stored or sent; they return at the next launch). */
export const useConsentDeclines = create<{ declined: Record<string, true>; decline: (key: string) => void; reset: () => void }>((set) => ({
  declined: {},
  decline: (key) => set((state) => ({ declined: { ...state.declined, [key]: true } })),
  reset: () => set({ declined: {} }),
}));
useSession.subscribe((state, previous) => {
  if (state.principal?.id !== previous.principal?.id) useConsentDeclines.getState().reset();
});
