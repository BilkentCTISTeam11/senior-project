# M6-01 review fixes (Code Reviewer)

Fix these in the uncommitted M6-01 work. Same rules: do not commit, do not restart servers.

1. **Signed-out vendor deep link to a thread.**
   - Problem: `keyif://messages/<id>` while signed out → gate → login → `loginDestination` drops every `returnTo` for
     vendor/admin → lands on Overview with the thread still mounted underneath.
   - Fix: `loginDestination` keeps a `returnTo` the role can reach.
     - Vendor: only `^/messages/[^/?#]+$` (a thread; not `/messages`, not `/messages/new`).
     - Admin: nothing for now.
   - After login, replace the whole stack: no leftover customer screen underneath. Back from the thread goes to the
     vendor shell.
   - Add jest for `loginDestination`, and a mobile web e2e for both cases: signed-in vendor opens `/messages/<id>`,
     signed-out vendor opens it, then signs in.
2. **Suspended handler scope.**
   - Act only on 403 `ACCOUNT_SUSPENDED` from a request made with the **current** session: capture the
     session version, or compare the request's bearer token with `useSession.getState().accessToken` at request time.
     A late response from a previous account must not sign out the new one.
   - Leave `postAuth` (login / refresh / logout) out of the global handler. Login maps `ACCOUNT_SUSPENDED` to the
     suspended message inline, every time, not just once. Logout never shows the suspended toast.
   - Refresh: a 403 `ACCOUNT_SUSPENDED` signs out with the suspended reason.
   - Keep the 20 s timeout on `postAuth`.
   - Tests:
     - late 403 after switching accounts does not sign out the new account;
     - suspended login shows the message on repeated attempts;
     - use the real `client` from `src/api/client.ts` in at least one test.
3. **Account switch without sign-out.**
   - Clear the query cache when a new pair belongs to a different `principal.id` than the previous session (login,
     adopt, refresh).
   - jest: customer A signed in → login as vendor B → no A data (`['me']`, inquiries) is visible or refetched with
     B's token.
4. **`/more` URL clash** between `(vendor)/more` and `(admin)/more` on web. Give them distinct paths, for example
   `vendor-more` and `admin-more`, or put each under its own segment. Update links/tests. Add an e2e that reloads the
   More page for both roles.
5. Remove the unused `customerRedirect` export if only tests use it, or use it.

Then run mobile eslint / typecheck / jest / full `test:e2e:web`, and Maestro `vendor-inbox.yaml`. Report files and
results.
