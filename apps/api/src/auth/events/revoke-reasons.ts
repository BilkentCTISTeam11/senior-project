/** Why a refresh token was revoked, on `refresh_tokens.revoke_reason`. No imports: the bootstrap CLI reads it too. */

/** Closed from outside (session list, admin, session limit, code set up or reset): refused later without the theft alarm. */
export const REVOKE_REMOTE = 'remote';
/** The session that set the sign-in code up, followed by a new one: over, but nobody closed it (its access token may finish its minutes). */
export const REVOKE_REPLACED = 'replaced';
