import { create } from 'zustand';
import { createJSONStorage, persist } from 'zustand/middleware';
import { clearChatResume } from '../assistant/chatResume';

export type Role = 'END_USER' | 'VENDOR_USER' | 'ADMIN';
export type VendorStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';
export type VendorMemberRole = 'OWNER' | 'MEMBER';

export interface Principal {
  id: string;
  email: string;
  role: Role;
  vendorId?: string;
  vendorStatus?: VendorStatus;
  vendorRole?: VendorMemberRole;
}

interface AuthState {
  accessToken: string | null;
  /** Decoded from the access token; hydrated on login and refresh. */
  principal: Principal | null;
  /** Non-persisted: true while a cold reload with an expired stored token is checking the refresh cookie. */
  restoring: boolean;
  setTokens: (pair: { accessToken: string }) => void;
  setRestoring: (restoring: boolean) => void;
  /** Signs the whole browser out: the other tabs find no token stored and follow. */
  clear: () => void;
  /** GENEL-22: changes this tab only, to a token another tab has stored, or to signed out while that tab's session goes on. */
  follow: (accessToken: string | null) => void;
}

interface AccessClaims {
  sub: string;
  email: string;
  role: Role;
  vendorId?: string;
  vendorStatus?: VendorStatus;
  vendorRole?: VendorMemberRole;
  exp: number;
}

function claimsOf(token: string): AccessClaims | null {
  try {
    const [, payload] = token.split('.');
    return JSON.parse(atob(payload!.replace(/-/g, '+').replace(/_/g, '/'))) as AccessClaims;
  } catch {
    return null;
  }
}

function decode(token: string): Principal | null {
  try {
    const json = claimsOf(token);
    if (!json || json.exp * 1000 < Date.now()) return null;
    return {
      id: json.sub,
      email: json.email,
      role: json.role,
      vendorId: json.vendorId,
      vendorStatus: json.vendorStatus,
      vendorRole: json.vendorRole,
    };
  } catch {
    return null;
  }
}

export const isLive = (token: string): boolean => decode(token) !== null;

/** Both tokens name a person, and not the same one. */
export function otherPerson(a: string | null, b: string | null): boolean {
  const [one, two] = [a, b].map((token) => token && claimsOf(token)?.sub);
  return Boolean(one && two && one !== two);
}

const KEY = 'keyif.auth';

/** The token all tabs share: null once one of them signed out, undefined when there is no telling (never stored, storage blocked). */
export function storedToken(): string | null | undefined {
  try {
    const { state } = JSON.parse(localStorage.getItem(KEY) ?? '{}') as {
      state?: { accessToken?: string | null };
    };
    return state?.accessToken;
  } catch {
    return undefined;
  }
}

const browserStorage = createJSONStorage<Pick<AuthState, 'accessToken'>>(() => window.localStorage);
let thisTabOnly = false;
let expiredOnLoad = false;
let last: string | null = null;

/**
 * Only the short-lived access token is persisted (localStorage); the refresh token
 * lives in an httpOnly cookie scoped to /api/v1/auth so scripts never see it.
 */
export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      accessToken: null,
      principal: null,
      restoring: false,
      setTokens: ({ accessToken }) => {
        expiredOnLoad = false;
        set({ accessToken, principal: decode(accessToken), restoring: false });
      },
      setRestoring: (restoring) => {
        thisTabOnly = true;
        try {
          set({ restoring });
        } finally {
          thisTabOnly = false;
        }
      },
      clear: () => {
        // D7: the chat-resume pointers (conversation and panel view) belong to the signed-in user and must not outlive the session.
        clearChatResume();
        expiredOnLoad = false;
        set({ accessToken: null, principal: null, restoring: false });
      },
      follow: (accessToken) => {
        if (!accessToken) clearChatResume();
        expiredOnLoad = false;
        thisTabOnly = true;
        try {
          set({ accessToken, principal: accessToken ? decode(accessToken) : null, restoring: false });
        } finally {
          thisTabOnly = false;
        }
      },
    }),
    {
      name: KEY,
      storage: browserStorage && {
        ...browserStorage,
        setItem: (name, value) => (thisTabOnly ? undefined : browserStorage.setItem(name, value)),
      },
      partialize: (s) => ({ accessToken: s.accessToken }),
      onRehydrateStorage: () => (state) => {
        if (state?.accessToken) {
          const p = decode(state.accessToken);
          if (p) {
            state.principal = p;
            last = state.accessToken;
          } else {
            // Not `clear()`: another tab may be renewing this session right now, and the refresh cookie may still be valid.
            if (claimsOf(state.accessToken)?.sub) {
              expiredOnLoad = true;
              last = state.accessToken;
            }
            clearChatResume();
            state.accessToken = null;
          }
        }
      },
    },
  ),
);

if (useAuthStore.getState().accessToken) last = useAuthStore.getState().accessToken;
useAuthStore.subscribe(({ accessToken }) => {
  if (accessToken) last = accessToken;
});

/** The token this tab held last. It still says whose tab this is after the person was signed out. */
export const lastToken = (): string | null => last;

/** True when rehydration found an expired (but structurally valid) access token that may be renewable via the refresh cookie. */
export const hasExpiredSessionOnLoad = (): boolean => expiredOnLoad;

/** The API ended this tab's session. The token another tab stored for somebody else meanwhile stays. */
export function endSessionHere(): void {
  const { accessToken, clear, follow } = useAuthStore.getState();
  if (otherPerson(storedToken() ?? null, accessToken)) follow(null);
  else clear();
}

export const useIsAuthenticated = (): boolean => useAuthStore((s) => s.principal !== null);
export const usePrincipal = (): Principal | null => useAuthStore((s) => s.principal);
export const useRestoringSession = (): boolean => useAuthStore((s) => s.restoring);
