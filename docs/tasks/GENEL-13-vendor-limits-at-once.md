# GENEL-13: three vendor limits hold for requests sent at the same moment

Branch `fix/genel-satici-sinirlari`, from `main` d29ef3f76. Status: implemented, waiting for review.
Requirements: FR-AST-04 (model requests), FR-ACC-02 (at least one location), FR-MOB-14 (team invitations). Same fault as GENEL-06.

## Goal

A store cannot pass a limit by sending several requests at once:

1. the plan's model requests per calendar month (and one open request per product);
2. the last store location, which cannot be removed;
3. one open invitation per e-mail address, across all stores.

## Cause

Each route read the count and wrote later, without a lock or a transaction. Requests that read at the same moment all see the
free place. Seen on `main` with `apps/api/test/vendor-limits-at-once.e2e.ts`:

- one request left, two products at once: 201 and 201; the same product three times at once: 201, 201, 201;
- two locations, both removed at once: 204 and 204, none left; the same location twice at once: the second answers 500;
- one address invited three times at once by one store: three 201; by two stores at once: two 201;
- three first saves of an appeal at once: three drafts (see the decision).

There is no seat limit: no plan column and no check counts team members, so there is nothing next to the invitation to pass.

## Decision

The way of GENEL-06: the check runs again inside one transaction, under a lock that is held to commit.

| Place                                  | Lock                                                                  | In the transaction                               | Outside it                                                            |
| -------------------------------------- | --------------------------------------------------------------------- | ------------------------------------------------ | --------------------------------------------------------------------- |
| `POST /vendor/model-requests`          | the store's row, `withVendorLock`                                     | open request, plan and month's count, insert     | the same two checks first (a refusal stores nothing), then the photos |
| `DELETE /vendor/locations/:id`         | the store's row, `withVendorLock`                                     | count of the store's **other** locations, delete | the ownership check                                                   |
| `POST /vendor/team/invites`            | an advisory lock on the address (as GENEL-03 does for a conversation) | open invitation, insert                          | the account check; the e-mail goes out after commit                   |
| `POST /vendor/team/invites/:id/resend` | the same lock on the address                                          | another open invitation, still pending, update   | the ownership check; the e-mail goes out after commit                 |
| First save of an appeal (`draft`)      | the store's row, `withVendorLock`                                     | the existing checks, insert                      | a draft that exists is found without the lock                         |

- An invitation is unique across stores, so the store's row does not cover it: two stores can invite one person at once.
- Photos of a model request are written before the lock, so the request that loses has photos in storage. They are deleted after
  its transaction ended (as `vendor-documents.controller.ts` does).
- Counting the other locations means that the same location removed twice at once is simply gone (both 204). On `main` the second
  request ended in a 500.
- The fourth row was not in the task. It is a limit of the same family (one appeal per decision), has the same fault and
  needs the same few lines.

- Sending an expired invitation again makes it open again, so it is refused with the existing `INVITE_PENDING` while a newer one is
  open. The page shows that text (a failed resend showed nothing before).
- The photos of a refused or failed model request are deleted, also when a later photo is invalid. They stay when the row is there
  although the answer to the commit was lost, or when that cannot be told.

Each transaction takes one explicit lock. A model request locks the store, then the product (the foreign key of its insert). A
photo model start locks the product first. When the two cross on the same product, Postgres ends one of them; the request then
tries once more.

Codes, messages and `details` are unchanged.

## Files

- `apps/api/src/vendor/vendor-model-requests.controller.ts`, `vendor-locations.controller.ts`, `vendor-team.controller.ts`,
  `vendor-appeals.controller.ts`; `apps/web/src/pages/vendor/VendorSettingsPage.tsx` (error text of a failed resend)
- `infra/.env.production.example`
- Tests: `apps/api/test/vendor-limits-at-once.e2e.ts`, `apps/api/src/config/production-example.spec.ts` (both new)

## Production example

`validateEnv` refuses a start when `AI_CHAT_MONTHLY_BUDGET_USD` is above `AI_MONTHLY_BUDGET_USD`. The example sets the first to 60
and left out the second, whose code default is 20. The line is added with a place to fill in. With its `<...>` places filled in, the
example now passes the API's check (kept by the new unit test) and the worker's; every variable that the compose files demand is there.

## Acceptance criteria

1. One model request left, two products at once: one 201, one 403 `QUOTA_EXCEEDED` with the same body, one row, and only that
   row's photos in storage. The same product three times at once: one 201, two 409 `REQUEST_OPEN`.
2. All locations removed at once: one stays, one 400 `LAST_LOCATION`. The same location twice at once: no server error.
3. One address invited several times at once, by one store or by two: one 201, the others 409 `INVITE_PENDING`, one row, one
   e-mail. Different addresses all go out.
4. No lock is held while a photo is stored; the e-mail is sent after commit.
5. An expired invitation is not sent again while the address has another open one, also at the same moment.
6. Three first saves of an appeal at once: one draft.
7. No change to the schema, migrations, OpenAPI or `packages/api-client`.

## Follow-ups (found by reading, not changed)

- **Invitations:** a partial unique index like `admin_invites_one_open` would make the rule hold in the database too; it needs a
  migration, a clean-up of old rows, and expired rows closed before a new insert.
- **Review reports:** `reviews/vendor-reviews.service.ts` (`writeReport`) and `reviews/reviews.service.ts` (`reportReview`) look for
  an open report and then create one; two at once give two rows in the admin queue. The customer side is not a vendor limit; a
  partial unique index suits both.
- **Campaigns** (`vendor/vendor-campaigns.controller.ts`): edit, publish and cancel check the status and then write without
  repeating it, so an edit can overwrite a decision made at the same moment. A state change, not a limit.
- **Photo order** (`catalog/vendor-products.controller.ts`, `addImage`): `sortOrder` is the count read before the insert; two uploads
  at once get the same number. No limit is involved.
- **Appeal documents** (`changeDocuments` in `removeDocument`) and **application documents** (`remove`) delete a file from storage while the row is locked.
- **Pre-check of a scan** (`capture-ai/precheck-store.ts`): the daily count can be passed by one or two; written down there as accepted.
- **Photos of a model request** stay in the bucket when the process dies between the upload and the commit; nothing sweeps them.

Looked at and in order: active listings (GENEL-06), application and professional documents (counted under a lock), appeal
documents (row lock), scan credits and photo model starts (store lock), listing drafts by AI (one lease per store), imports
(claimed once), room crops (row lock). Visual searches (`visualSearchQuota`) are shown but not enforced anywhere.

## Not touched

`packages/*`, the Prisma schema, `projects/**`, `ai/**`, account deletion, web and mobile.
