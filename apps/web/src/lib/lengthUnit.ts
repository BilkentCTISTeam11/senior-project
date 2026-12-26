import { type LengthUnit } from '@keyif/scene-engine';
import { create } from 'zustand';
import { useMe } from '../auth/auth.api';
import { usePrincipal } from '../auth/auth.store';

/** PRO-V2-14: lengths in millimetres for Pro accounts and the new length fields. Baked in at build time; only `1` turns it on. */
export const mmInputEnabled = (flag: string | undefined = import.meta.env.VITE_MM_INPUT as string | undefined): boolean => flag === '1';

/** The choice belongs to the account, not to the browser: two people at one computer keep their own. */
export const lengthUnitKey = (userId: string) => `renoda.lengthUnit.v1.${userId}`;

/** Choices made since the page was loaded, by account: they reach every reader, and hold also where storage is blocked. */
const useChoices = create<Record<string, LengthUnit>>(() => ({}));

function remembered(userId: string): LengthUnit | null {
  try {
    const value = localStorage.getItem(lengthUnitKey(userId));
    return value === 'mm' || value === 'cm' ? value : null;
  } catch {
    return null;
  }
}

function choose(userId: string, unit: LengthUnit): void {
  useChoices.setState({ [userId]: unit });
  try {
    localStorage.setItem(lengthUnitKey(userId), unit);
  } catch {
    /* blocked storage: the choice holds until the page is loaded again */
  }
}

export interface LengthUnitChoice {
  unit: LengthUnit;
  /** Pro accounts only, and only once the server has said so. */
  canChoose: boolean;
  setUnit: (unit: LengthUnit) => void;
}

const OFF: LengthUnitChoice = { unit: 'cm', canChoose: false, setUnit: () => undefined };

/** The unit lengths are typed and shown in: mm for Pro unless cm was chosen, cm for everybody else. A display only: rooms are kept in metres. */
export function useLengthUnit(): LengthUnitChoice {
  // The flag is fixed when the app is built, so the order of the hooks never changes. With it off the plan of the account is not asked for.
  if (!mmInputEnabled()) return OFF;
  // eslint-disable-next-line react-hooks/rules-of-hooks
  return useAccountUnit();
}

function useAccountUnit(): LengthUnitChoice {
  const userId = usePrincipal()?.id ?? null;
  const me = useMe();
  const chosen = useChoices((choices) => (userId ? choices[userId] : undefined)) ?? (userId ? remembered(userId) : null);
  const pro = me.data?.entitlements?.proTools === true;
  // Without an answer yet, what this account chose before is the best guess; without any answer at all it is cm.
  const guess = !me.data && !me.isError ? (chosen ?? 'cm') : 'cm';
  return {
    unit: pro ? (chosen ?? 'mm') : guess,
    canChoose: pro && userId !== null,
    setUnit: (unit) => {
      if (userId) choose(userId, unit);
    },
  };
}
