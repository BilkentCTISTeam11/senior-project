/** Why a refresh token was revoked, on `refresh_tokens.revoke_reason`; empty when a refresh used it up. No imports: the bootstrap CLI reads it too. */

/** Closed from outside (session list, admin, session limit, new password, code set up or reset): refused later without the theft alarm. */
export const REVOKE_REMOTE = 'remote';
/** The session went on with a new token (code set up, password change), or its account is being deleted: over, but nobody closed it (its access token may finish its minutes). */
export const REVOKE_REPLACED = 'replaced';
/** GENEL-20: signed out by its holder, or closed by the theft alarm: a refresh under way is refused, and presenting it later is still a sign of theft. */
export const REVOKE_ENDED = 'ended';
