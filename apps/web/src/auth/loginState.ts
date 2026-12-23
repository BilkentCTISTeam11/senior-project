/** What another page hands the sign-in pages through the router state. All of it is optional and only shown or prefilled. */
export interface LoginState {
  returnTo?: string;
  email?: string;
  /** An invitation was accepted but the sign-in was not finished there (GENEL-01). */
  notice?: 'accountCreated' | 'teamJoined';
}

export const loginStateOf = (state: unknown): LoginState => (state as LoginState | null) ?? {};

/** The i18n key of each notice. */
export const LOGIN_NOTICE = { accountCreated: 'adminInvite.created', teamJoined: 'vendorInvite.joined' } as const;
