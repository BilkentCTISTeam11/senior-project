# 47c — Sharing security fixes (from the security review)

Status: done (feature/sharing, committed together with this file). ClickUp: `z8tj1hg5ry`. Branch `feature/sharing`, on top of `44cee68`.

This is a small task. Keep the diff minimal and do not reformat existing code.

## 1. Tokens and codes must not reach the logs (medium)

**Problem.** `apps/api/src/app.module.ts:32-38` uses pino-http's default request serializer, which logs `req.url`. So
`/api/v1/public/shares/<token>`, `/api/v1/copy-invites/<code>` and `/api/v1/copy-invites/<code>/accept` are written to
the logs with the raw secret.

**Fix.**

- Add a `serializers.req` (or `customProps` / `wrapSerializers`, whichever pino-http supports cleanly) that replaces the
  path segment after `/public/shares/` and after `/copy-invites/` with `[REDACTED]`. Leave
  `/designs/:id/copy-invites` and `DELETE /copy-invites/:id` alone; a UUID id is not a secret. Applying the same regex to
  them is also acceptable, if that is simpler.
- Put the redaction helper in its own small exported function, for example `common/redact-url.ts`.

**Test.** Unit-test the helper with all three paths, with a query string, and with an unrelated path.

## 2. The public cost must not include unpublished products (medium)

**Problem.** `publicShare` limits `products` to ACTIVE products from APPROVED vendors. But `cost` comes from
`designs.evaluate()` → `catalogFor()` (`designs.service.ts:206-209`), which filters only `deletedAt: null`. So
`cost.lines` and `cost.vendors` expose the name, price, variant and vendor of DRAFT, REJECTED or suspended-vendor
products to anonymous visitors.

**Fix.** In `SharingService.publicShare`, compute the cost only from published products:

- Build the priced map restricted to the published id set. A small optional `productFilter` / `publishedOnly`
  parameter on `catalogFor` / `evaluate` is fine, but do not change the owner's editor behaviour.
- Items whose product is not published go into `unpriced`.
- Also drop those items from the public `scene.items`, so their `productId`s are not exposed either. This changes the
  public payload only; nothing is written.

**Test.** In `sharing.e2e.ts`:

1. Place an ACTIVE product and a second product.
2. Set the second product to DRAFT (or suspend its vendor) through Prisma.
3. Assert that the public response's `cost.lines`, `cost.vendors`, `scene.items` and `products` contain no trace of the
   second product's id, name or vendor, and that the first product is still priced.

## 3. Referrer policy on the share and invite pages (low)

While `SharePage` and `InvitePage` are mounted, add `<meta name="referrer" content="strict-origin">` (or `no-referrer`),
the same way `SharePage` already adds `robots noindex`, and restore it on unmount. Extend the existing `SharePage` test.

## 4. Token and code format check (info)

Before hashing, validate `:token` and `:code` against `^[A-Za-z0-9_-]{43}$` (256-bit base64url). On mismatch, return
the same uniform 404 `NOT_FOUND`. Do not return 400, so there is no format oracle. Add one e2e assertion.

## Out of scope (note them in the report, do not change)

- The `NODE_ENV` default and rate-limit skip in production config.
- The quota lock in the normal room/design create paths.
- The source/originClass carried by copies.

## Environment

- Worktree `sharing`, DB `keyif_sharing`, Valkey 2. Do not touch other worktrees or databases.
- Ports 3000/5173 now run the **main** dev server. Do not stop it, and do not run Playwright; this task does not need it.
- Fixed commands:
  - `pnpm --filter @keyif/api test:e2e > /tmp/47a-e2e.log 2>&1`. Start the worker first with
    `LOG_LEVEL=warn WORKER_TMP_DIR=/tmp/47a-worker pnpm --filter @keyif/worker dev`, and stop it after.
  - Smoke API: `API_PORT=3002 LOG_LEVEL=warn pnpm --filter @keyif/api dev`.

## Verify — report each with its output

1. **Build:** `pnpm --filter @keyif/api build && pnpm --filter @keyif/web build`.
2. **Static + unit:** `pnpm lint && pnpm typecheck && pnpm test`.
3. **API e2e:** the fixed command.
4. **Smoke test:** on :3002, with `LOG_LEVEL=info` for this run only, fetch a public share with `curl`, then show with
   `grep` that the raw token does not appear in the API's log output while `[REDACTED]` does.
5. **Manual test steps:** a short list.

Do **not** commit. Write the report to `docs/tasks/47c-sharing-security-fixes.report.md`.
