# M9-3W: server purge of object crops and generated models (runbook)

Scope: spec `M9-3-detector-consent-and-release.md` §1 (D6, D7, D11), §4, §7. The new consent types (DETECTOR, OBJECT_PHOTOS,
OBJECT_PHOTOS_GEN) are phase 3b; this runbook covers what exists today.

## What is purged, and when

| Trigger | Crops (private bucket `u/<user>/rooms/<room>/crops/…` + `room_object_crops`) | Generated models (asset bucket `gen/<room>/<uuid>.glb` + `generatedModel` in the room document) |
|---|---|---|
| `DELETE /rooms/:id` (also the last room of a home: there is no home delete endpoint) | that room | that room |
| `POST /users/me/consents/capture/withdraw` (stays `204`) | the account | the account (rooms remain) |
| `PUT /admin/users/:id/features` without `ROOM_DETECTOR` | the account | the account |
| Retention sweep (daily, advisory lock) | older than 30 days, deleted rooms or accounts, accounts without the flag, accounts with CAPTURE withdrawn and not granted again | rooms that still carry a model and are deleted, belong to a deleted account, a CAPTURE-withdrawn account or an account without the flag; plus orphans under the prefix of rooms deleted in the last 30 days and rooms of CAPTURE-withdrawn accounts |

`HOME_OBJECT_CROPS` does not exist on this branch (M9-2); when it lands its removal must call `purgeUserBestEffort`.

## Rules the code keeps

- Idempotent: a second run finds nothing. Counts only in logs (no user or room ids, no personal data).
- A model key is deleted only if it is exactly `gen/<uuid>/<uuid>.glb` **and** its room segment is one of the account's own rooms.
  A key that another room (a sibling room on a room purge, any room of another account) still references is kept; only the
  purged room's field is cleared. A crop key is deleted only under `u/<user>/rooms/` and `crops/` (ids must be lower-case UUIDs).
- Order: objects first, then document fields / rows. A failed delete keeps its marker: the crop row, or the `generatedModel`
  field (and the object). The request still succeeds; the sweep finishes it. Editing a room document bumps `updated_at`.
- Account gate: `DetectorAccountGate` now also requires an active CAPTURE consent, so after a withdrawal the model download and
  crop upload/list answer 404 at once and purged data cannot be re-uploaded. Deleting one's own crops needs only ownership.
- A failed bucket listing changes nothing for that room (no field is cleared), so the marker stays.
- Error messages and logs carry no account, room or key ids (UUIDs are redacted); concurrent withdrawals share one purge.
- The withdraw and delete endpoints return the same status as before (no OpenAPI change). A `{purge: 'done'|'pending'}` body
  is phase 3b (the generalised withdraw endpoint, spec §3.2). Until then `pending` shows only in the log and the exit code below.

## Operator command (server side)

```
pnpm --filter @keyif/api purge:user -- --user <userId> [--room <roomId>] --expect-database NAME \
  --expect-bucket NAME --expect-private-bucket NAME [--allow-remote] [--yes]
```

No `.env` is read. Set explicitly: `DATABASE_URL`, `S3_ENDPOINT`, `S3_BUCKET` (asset), `S3_ACCESS_KEY_ID`,
`S3_SECRET_ACCESS_KEY`, `S3_PRIVATE_BUCKET` (and `S3_PRIVATE_ACCESS_KEY_ID` / `_SECRET_ACCESS_KEY`; required in production).
`--expect-database` must equal `current_database()`, and `--expect-bucket` / `--expect-private-bucket` the bucket names in the
environment, or it refuses. An `S3_ENDPOINT` that is not this machine (live R2) is refused unless `--allow-remote` is given. Without `--yes` it is a dry run (counts only).
Exit 0 = done or dry run, 1 = refused / failed / `pending` (run it again), 2 = usage. Local example (M9 worktree only):
`--expect-database keyif_m9 --expect-bucket keyif-m9 --expect-private-bucket keyif-m9-private`. Live: only after the owner's go, a manual backup, and with the live values.

`crops-purge --sweep` still runs the crop sweep only; the scheduled API sweep runs both parts.

M9-4 P3 detection summaries (`rooms.detection_summary`) and their derived copies (`room_match_runs.proposal.surface`, the `s-` keys of `room_match_design_state.entries`) are purged by the same
`purge-user --yes` (database only, one transaction, account or one room), by the DETECTOR withdrawal and the ROOM_DETECTOR removal (same transaction as the change), by the account-deletion
content step, and by the scheduled sweep for deleted rooms and accounts and accounts without ROOM_DETECTOR. There is no age limit. The matcher proposals still hold the detector boxes
(owner decision L7). A data-subject access request must include the column and the run proposals; backups hold both until their retention ends.

## Operator-local copies (D8, D12): not automated yet

After a withdrawal or a deleted account, also, on the operator's Mac (`tools/m9-match`):

1. For each room of that account: `gen purge --room <roomId> --yes` (fal outputs and payloads; fal inputs expire by their
   upload lifetime and cannot be deleted).
2. Delete the room's local data under the m9-match data dir (`~/m9-match-data/…/<roomId>/`, MATCH scores, reports, fal outputs).
3. Note the date. The spec's `tools/m9-match purge-user --user <id> --yes` (with a ledger line and a `purge_request` consent
   evidence event, spec §7) is not built; it needs the consent-evidence table of phase 3b.

## Follow-ups

- Cross-room reference checks (`document @> …`) have no index and scan `rooms` once per purged room. Fine at test-account scale;
  add a GIN index on `rooms.document` (a migration, owner's go) before this runs on many rooms.
- `tools/m9-match gen place` writes `generatedModel` straight into the DB. It should check the account's active CAPTURE consent
  (and, in phase 3b, OBJECT_PHOTOS_GEN) before placing, so the purge never has to undo a placement made after a withdrawal.

## Tests: isolated e2e only

The e2e suites never run against `keyif_m9`. `node test/run-e2e-m9.cjs <files>` (or `pnpm --filter @keyif/api test:e2e:m9 <files>`)
loads `apps/api/test/m9-e2e.env`: DB `keyif_m9_e2e`, Redis DB 12, buckets `keyif-m9-e2e` and `keyif-m9-e2e-private`.
`node test/run-e2e-m9.cjs --migrate` runs `prisma migrate deploy` against that DB only. A guard (`test/helpers/e2e-guard.ts`, in
the global setup and in `createTestApp`) refuses any target whose database does not end in `_e2e`, whose buckets do not end in
`-e2e` / `-e2e-private`, or that does not use Redis DB 12. `apps/api/.env` (dev) is never changed.


## Before DETECTOR_CONSENT_ENFORCED is turned on for an environment (M9-3b)

`DETECTOR_CONSENT_ENFORCED` is false in development (the gates log and allow) and true by default when `NODE_ENV=production`
(set it explicitly to `false` to override). While it was off, crops and generated models could be stored without an
OBJECT_PHOTOS / OBJECT_PHOTOS_GEN row. Before flipping it on for a live environment (and after taking a manual backup):

1. Run the read-only audit (it deletes nothing): `DATABASE_URL=... pnpm --filter @keyif/api consent:audit --expect-database NAME --list`.
2. For every account it lists, decide with the owner, then purge with `purge:user` (dry run first, then `--yes`), or ask the
   person for consent in the app.
3. Only then switch enforcement on. Afterwards the retention sweep removes rows of accounts that withdraw a consent.

Sending crops to fal.ai is fail-closed regardless of the flag: `tools/m9-match` (`gen run`, `gen watch`) re-reads the crop owner's
OBJECT_PHOTOS_GEN row before every upload and submit and refuses (counting the refusals) when it is not current. The API never
calls fal.ai.
