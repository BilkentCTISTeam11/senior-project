# M9-4 P1a security and privacy review (independent sub-agent, 2026-11-14)

Scope: `534f7591..` P1a commits. Read-only; unit tests and shellcheck run by the reviewer. Verdict: nothing blocks the dark P1a code (flag off,
profile `matcher`, engine stub); the two BLOCK items had to be fixed before ROOM_MATCH_ENABLED is turned on for real data.

| # | Finding | Disposition |
|---|---|---|
| B1 | Derived data outlives consent, crops and rooms (purges, soft room delete, a RUNNING PHOTO run writing after a purge, PHOTO queued with a pending withdrawal) | Fixed: PHOTO runs dropped with their crops (owner delete, purge of room/account, retention sweep), all runs dropped on room delete, PHOTO enqueue needs OBJECT_PHOTOS, the matcher re-checks room and crops before writing. Account deletion goes through `purgeObjectData`; SIZE runs of a deleted account go with the 30-day hard delete (cascade) |
| B2 | `matcher-egress.sh` is not an egress control (non-atomic load, no `input` chain, not persistent, `check` counts any error as blocked) | Fixed in the script (atomic transaction, `input` chain, timeout-only "blocked", gateway probe, systemd ordering documented). Still written on macOS and not run on Linux: no egress restriction is claimed |
| 3 | Role grants whole tables; can overwrite `decisions`, `user_id`, `room_id`; no statement timeout | Fixed: column grants, result-column UPDATE, `statement_timeout`, `REVOKE CREATE ON SCHEMA public FROM PUBLIC` |
| 4 | No start-up check of the database role | Fixed: refuses a superuser or a role that reads `users` or `designs` |
| 5 | Valkey has no ACL: the matcher reaches every queue | Carried forward (§10a): ops step with the first enablement |
| 6 | Matcher on `default` network, not an internal postgres/valkey one | Carried forward (§10a) |
| 7 | GEN crops read without OBJECT_PHOTOS_GEN | Fixed: MATCH crops only (enqueuer, `listCrops`) |
| 8 | Unbounded run rows | Carried forward (§10a): retention with P1b |
| 9 | eslint boundary uses literal patterns | Accepted, noted: the env refusal, the own env file and the role check are the boundary |
| 10 | Image decode without a format allowlist | Fixed: jpeg/png/webp only, before any decode |
| 11 | Forbidden-env list incomplete | Fixed: credential-name pattern in production |
| NIT | logs carry ids; md5 before the flag check; model free text; backfill role; password on the command line; crop-reader comment | Fixed: gate before md5, `--model` restricted, role script prompts for the password, comment. Ids in logs and the owner role for the one-off backfill: accepted/noted |

Checked and sound (reviewer): crop reader prefix pinning (anchored regex, own user and room from the DB run row, 2 MB cap); GET owner-only,
flag-gated, no enumeration, no hashes returned; enqueue gating and idempotency; matcher env separation, read-only root, `cap_drop`, profile;
parameterised SQL; backfill SSRF guard (exact origin, no redirects, 5 MB, timeout, `--yes` + `--expect-database`); migration and rollback.
