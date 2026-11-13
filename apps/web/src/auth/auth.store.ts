import { create } from 'zustand';
import { persist } from 'zustand/middleware';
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
  setTokens: (pair: { accessToken: string }) => void;
  clear: () => void;
}

function decode(token: string): Principal | null {
  try {
    const [, payload] = token.split('.');
    const json = JSON.parse(atob(payload!.replace(/-/g, '+').replace(/_/g, '/'))) as {
      sub: string;
      email: string;
      role: Role;
      vendorId?: string;
      vendorStatus?: VendorStatus;
      vendorRole?: VendorMemberRole;
      exp: number;
    };
    if (json.exp * 1000 < Date.now()) return null;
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

/**
 * Only the short-lived access token is persisted (localStorage); the refresh token
 * lives in an httpOnly cookie scoped to /api/v1/auth so scripts never see it.
 */
export const useAuthStore = create<AuthState>()(
  persist(
    (set) => ({
      accessToken: null,
      principal: null,
      setTokens: ({ accessToken }) => set({ accessToken, principal: decode(accessToken) }),
      clear: () => {
        // D7: the chat-resume pointers (conversation and panel view) belong to the signed-in user and must not outlive the session.
        clearChatResume();
        set({ accessToken: null, principal: null });
      },
    }),
    {
      name: 'keyif.auth',
      partialize: (s) => ({ accessToken: s.accessToken }),
      onRehydrateStorage: () => (state) => {
        if (state?.accessToken) {
          const p = decode(state.accessToken);
          if (p) state.principal = p;
          else state.clear();
        }
      },
    },
  ),
);

export const useIsAuthenticated = (): boolean => useAuthStore((s) => s.principal !== null);
export const usePrincipal = (): Principal | null => useAuthStore((s) => s.principal);
