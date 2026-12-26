# Task 76: results that changed with the database session time zone

ClickUp z8tj1j8tja (R-082). API only; no schema or data change.

## Goal and acceptance

- The suspended-users list and the credit-limit preview are the same in a UTC and a Europe/Istanbul session.
- The admin users and admin insights tests pass in both.

## Cause

`timestamp` columns hold UTC. The pg adapter sends a Date as its UTC wall clock without an offset, so
`${date}::timestamptz AT TIME ZONE 'UTC'` read it in the session zone and moved it three hours in Istanbul. A suspension that had just
ended still counted, and the preview looked for a credit month that does not exist. `now()` against a `timestamp` column, column
defaults and `timestamptz` values read back depend on the session zone too.

## Decisions

- Every API and CLI connection is opened in UTC (`prisma/pg-adapter.ts`). This covers the raw SQL that relies on `now()`.
- The five copies of the `utc()` helper became `prisma/sql-time.ts`, which casts to `timestamp` and does not depend on the session.
- The vendor inbox request meter keeps Istanbul calendar months, now compared as UTC and stepped in local time like the sample meter
  (last month began a day early after a 30-day month).

## Not covered

- `apps/worker`, `prisma/seed.ts`, migrations and `psql` open their own connections and keep the server's zone.
- `src/commerce` is unchanged in code; its connections now run in UTC like the rest of the API.
- A `DATABASE_URL` with its own `options` parameter replaces the pin.

## Tests

- `test/admin-users.e2e.ts` and `test/admin-insights.e2e.ts` run once per zone (`test/helpers/session-zone.ts`); no workflow change.
- `test/db-session-zone.e2e.ts`: the adapter's session is UTC.
