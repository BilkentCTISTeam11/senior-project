# CV2-05h bootstrap — independent code and security review

Reviewer: Code Reviewer sub-agent (read-only; no edit, commit, deploy, DB write, tmux or dev-server contact).
Date: 2026-10-28. Branch `feature/catalog-v2-next`, uncommitted tree. Scope: the production bootstrap only (the editor, lighting, mount and credits work in the same tree was ignored).

## Verdict: CHANGES REQUIRED (small, targeted)

The design is sound and the code is clean. It fixes the live 500 with the smallest possible write set, shares one plan definition with the dev seed, and refuses the obvious dangerous admin inputs. One operational defect (finding 1) can make the bootstrap abort on the live host and so block the very fix it exists for, and two safety rails (findings 2 and 3) are weaker than the docs claim. None is a data-loss risk. Fix 1 to 4 before the owner runs step 2.1; the rest can follow.

## Checks run

| Check | Result |
| --- | --- |
| `pnpm --filter @keyif/api typecheck` (`tsc --noEmit -p tsconfig.json`) | clean |
| `vitest run src/bootstrap/bootstrap.spec.ts` (api) | 11/11 pass |
| `vitest run src/catalog-import/snapshot.test.ts` (worker) | 3/3 pass; whole `src/catalog-import` dir 109/109 pass |
| `tsc --noEmit -p apps/worker/tsconfig.json` | clean |
| `tsc -p apps/api/tsconfig.build.json --outDir <scratchpad>/tscout --incremental false` | emits `bootstrap/{cli,admin,bootstrap,plans,roomTemplates}.js`; `bootstrap.spec.ts` excluded (build config excludes `**/*.spec.ts`); nothing written to `apps/api/dist` |
| Imports of the emitted files | only `../generated/prisma/client`, `../auth/password`, `@prisma/adapter-pg`, `@keyif/scene-schema`, `node:*`; nothing from `prisma/` or `seed/` (the room directory is found at run time by walking up, see 6) |
| swc (the real `nest build` builder, `.swcrc`) on `cli.ts` and `roomTemplates.ts` | compiles; `require.main === module` and `__dirname` survive |
| Emitted `cli.js` run with no DB: no `DATABASE_URL` / unknown flag | exit 1 / exit 2, no connection attempted |

Not run (by instruction or impossible here): `run-bootstrap.cjs` (creates a scratch database), any docker build, anything on the server. The compiled `dist/bootstrap/cli.js` inside the image has never run against a database; `run-bootstrap.cjs` drives the TypeScript source through `tsx` (finding 6).

## Findings

### 1. Medium-high — a half-set or placeholder `ADMIN_*` in the live env aborts the whole bootstrap, with no way around it except editing the env and recreating the container
`apps/api/src/bootstrap/admin.ts:18-25`, `bootstrap.ts:31-41`, `cli.ts:20-57`, runbook step 2.1.

- `ADMIN_EMAIL` is also the team mailbox (`mail.service.ts:38,64`; `env.schema.ts:56-57`), so a live `infra/.env.production` can plausibly carry `ADMIN_EMAIL` alone, or the copied example placeholder `ADMIN_PASSWORD=<random, 16+ characters>` (it passes the API's `min(8)` schema, so the API boots happily).
- `adminFromEnv` then throws ("must both be set") or `assertAdminAcceptable` throws (placeholder), `preflight` runs before any write, and the run exits 1 with no plans seeded. Registration stays broken.
- `docker compose exec` sees the environment the container was created with. Fixing `.env.production` needs `up -d --force-recreate api` (a restart on a live service), which the runbook does not mention. There is no `--no-admin` flag.
- Also: creating a SUPER_ADMIN is driven by ambient variables that exist for another purpose (mail routing). A super-admin creation should be an explicit act.

Fix: add an explicit flag. Either `--no-admin` (skip even if the variables are set) or, better, make creation opt-in with `--create-admin` (ADMIN_* only read then; today's "both or neither" and acceptability rules stay). Update step 2.1: first run with no admin flag to fix registration, create the admin separately. Document that env edits need a recreate and that the container env also keeps `ADMIN_PASSWORD` in `docker inspect` of api, worker, migrate and backup (the runbook's "consider blanking" should say recreate is needed to take effect).

### 2. Medium — the production password rules are gated on `NODE_ENV=production`, so the local entry point bypasses them
`apps/api/src/bootstrap/admin.ts:34-45`, `prisma/seed-bootstrap.ts:10-13`, `cli.ts:24`.

`pnpm --filter @keyif/api seed:bootstrap` (documented in deploy-ai-server.md 4.1 as "the same code ... with `DATABASE_URL` pointing at the target") loads `.env` through dotenv and does not set `NODE_ENV`. A developer with `ADMIN_PASSWORD=<former dev admin default>` (or the seed default via `.env`) pointing at the live URL gets a live super admin with the public password. The bootstrap is a production-intent tool; only the dev seed needs the lenient default.

Fix: in `assertAdminAcceptable` apply the former-dev-default refusal and the 12-character minimum unconditionally, and let `prisma/seed.ts` keep its dev leniency through a parameter (for example `{ lenient: true }`). Alternatively make `seed-bootstrap.ts` default `NODE_ENV` to `production`.

### 3. Medium — default-plan uniqueness is checked against the code list, not against the database
`apps/api/src/bootstrap/plans.ts:122-137` (list check), `150-174` (seeding), `168` (sync); `auth.service.ts:564` (`findFirst({ audience, isDefault: true })`, no `orderBy`); `entitlements.service.ts:171`.

`planDefinitionProblems` proves the six built-in plans have exactly one default per audience. Three real states break registration or make it nondeterministic while the CLI still reports success:
- create-only against a database where an admin already created another default plan: two defaults per audience, and `findFirst` picks one arbitrarily;
- create-only where `user_free` exists but `isDefault` was turned off and nothing else is default: the bootstrap prints `kept [user_free ...]`, exit 0, sign-up still answers 500;
- `--sync-plans` after an admin moved the default flag to another plan: `user_free` becomes default again and the other keeps its flag, two defaults.

The schema has no partial unique index (compare `product_family_members_one_default`). For the live database as described (empty `plan_definitions`) this is not triggered, so it is not a blocker for the first run, but the tool's job is exactly "registration works afterwards".

Fix: after seeding, count `isDefault` rows per audience in the database; fail (exit 1, after the writes, with a clear message) unless each is exactly 1, and in `sync` demote other defaults of the audience in the same step. Optionally add a partial unique index `(audience) WHERE is_default` in a later migration.

### 4. Medium — the "refused before the first write" and "database must be keyif" claims are not true as written
`apps/api/src/bootstrap/admin.ts:58-64`, `bootstrap.ts:48-51`, runbook lines 244-246.

- The existing-non-admin refusal (`ensureAdmin`) runs last, after plans and room templates are written. The runbook says "A refusal prints `bootstrap failed: <reason>` and exits 1 before the first write". That holds for env-derived refusals only. The writes are idempotent so the damage is nil, but the exit code is 1 with a half-applied state and the statement is wrong.
- The target database name is printed (good, no credentials) but the instruction "`database=` must be `keyif`; anything else: STOP" is checked after the writes happened. Inside the api container `DATABASE_URL` is the live one by construction, but the same code path is advertised for dev machines through a tunnel.

Fix: do the user lookup in `preflight` (it already needs a client; read-only) and add `--expect-database <name>` (refuse before writes when `current_database()` differs); put `--expect-database keyif` in the runbook command. Otherwise correct the runbook wording.

### 5. Low — room template semantics differ from plans: always overwritten, soft-deleted templates come back, not transactional
`apps/api/src/bootstrap/roomTemplates.ts:65-122`.

- The "equal to file" skip is correct and safe for what it compares: canonical (key-sorted) JSON for `document` and `floorPolygon`, `name`, `schemaVersion`, `ceilingHeight` (a `Float`, so `===` works), opening count, `userId === null`, `isTemplate`, `deletedAt` null. A re-run on unchanged data touches nothing, which `run-bootstrap.cjs` proves.
- It does not compare `source`, `originClass`, or the `room_openings` row contents (only the count). Rows edited out of band with the same count are not repaired. Acceptable, but say so.
- Anything that differs is overwritten, and `deletedAt: null` (line 104) resurrects a template an admin soft-deleted. This is the opposite of the plans rule ("admin edits survive") and the runbook only advertises the latter. If admins can edit or hide templates, a re-run will undo it; if they cannot, a one-line note suffices.
- `upsert`, `deleteMany`, `createMany` are three statements without a transaction. A crash between them leaves a template without openings; the next run repairs it (count differs), so this is self-healing. Wrapping each template in `$transaction` would make it atomic but changes the `Pick<PrismaClient, ...>` parameter type.

### 6. Low — the compiled path in the image was reasoned, not exercised
`infra/docker/api.Dockerfile:27-28,41`, `roomTemplates.ts:22-31`, `test/run-bootstrap.cjs`.

Layout check by reading: build puts `seed/rooms` at `/app/seed/rooms` (WORKDIR `/app`), the runtime stage copies it to the same path, the compiled file lives at `/app/api/dist/bootstrap/`, and the upward walk tries `/app/api/dist/bootstrap/seed/rooms`, `/app/api/dist/seed/rooms`, `/app/api/seed/rooms`, `/app/seed/rooms` (found). `apps/api/prisma/seed/` does not match `seed/rooms`. Correct. Runtime dependencies (`@prisma/adapter-pg`, `@keyif/scene-schema`, `zod`, `argon2`/`hash-wasm`, `pg`, generated client) are all in the api's production dependencies, and `dotenv` is not used by `cli.js`. `nest build` with swc emits `dist/bootstrap/cli.js` like it does `dist/main.js` (build config includes `src/**/*.ts`, `rootDir ./src`).

Remaining risk is that nobody has run `node dist/bootstrap/cli.js` from a built image. The runbook's `ls` precheck of `cli.js` and `index.json` before running is the right guard. Suggest also running the rehearsal once through the compiled output (`nest build` into a scratch dir, then `node <dist>/bootstrap/cli.js` against the scratch database in `run-bootstrap.cjs`) so the swc output is covered.

### 7. Low — error output and env details for the admin password
`apps/api/src/bootstrap/cli.ts:51-53`, `admin.ts:23-24`.

- Confirmed: the plaintext password is never logged. `cli.ts` prints the database name, `NODE_ENV`, plan codes, counts and `admin: created|existing|not requested`. Refusal messages contain only the public dev default.
- `console.error(\`bootstrap failed: ${error.message}\`)` prints a Prisma error message verbatim. Prisma messages can embed the call site and arguments; at worst the argon2 hash of the admin password, never the plaintext. The runbook tees this output to `$BK/bootstrap-*.txt`. Prefer printing only `error.name`/`code` for non-Error-subclass-we-own cases, or keep as is and accept (hash only).
- `adminFromEnv` checks `password.trim()` for blankness but uses the untrimmed value. A trailing space from an env file becomes part of the password; nit.
- Compose `env_file` interpolates `$` and treats ` #` as a comment, so a generated password containing them is silently altered and the admin is created with a different password than intended. Add one line to the runbook: use letters, digits and `-_.` only, and sign in immediately to verify.

### 8. Low — the dev seed still promotes and overwrites, and only the default password is refused
`apps/api/prisma/seed.ts:27,32`.

Production `pnpm seed` with a real `ADMIN_PASSWORD` passes the new guard, then upserts the user (existing account promoted to ADMIN, `emailVerified` forced) and seeds the legacy demo vendors with the former dev vendor default. The docs say never run it on live; enforce it: `if (process.env.NODE_ENV === 'production') throw` at the top of `main()`, since the bootstrap now exists for that environment.

### 9. Nit
- `admin.ts:29` the `/[<>]/` test is subsumed by the e-mail regex plus the placeholder rule; harmless.
- Placeholder detection (`^<.*>$`) only catches the example's shape; `CHANGE_ME`-style values pass if long enough. Consider also refusing values listed in the example file.
- `plans.ts:21-26` `num` accepts negative numbers and non-integers for quotas; `PLAN_FREE_*` come from an operator-controlled env so low risk, but `Number.isInteger(v) && v >= 0` costs nothing.
- Runbook line 236 "writes only into empty tables" is true for plans but not guaranteed for `rooms` or `users` on a database that was partly seeded; the preceding checks (SQL block) cover it only after the fact. Suggest a pre-run count of `plan_definitions`, `users`, `rooms WHERE is_template`.

## What was verified as correct

- Admin creation: only creates; an existing account is never modified (no password write, no role change); an existing non-ADMIN account is refused; an existing ADMIN keeps its `AdminMember` row untouched (`update: {}`, so a DISABLED membership stays disabled), and a missing membership is created as SUPER_ADMIN, matching the A14 comment. E-mail is lowercased like `AuthService` (`auth.service.ts:82`). Hash is the same argon2id helper the login uses.
- Plans: create-only is the default and is correct (existing row never rewritten, `kept` reported); `--sync-plans` is opt-in; one definition list shared with `prisma/seed.ts`. The `PLAN_FREE_*` handling preserves the old seed semantics except that a blank value now falls back instead of becoming `0` (`Number('')` was 0 before): an improvement.
- Worker preflight: `requireVendorFreePlan` throws `plan_vendor_free_missing`; `cliFailure` accepts the `plan_` prefix and maps it to exit 2 (4 stays for `plan_stale`, 5 for unexpected target/store). In `apply` the early plan runs before `BEGIN` and the locked recomputation inside the transaction, where a throw reaches the existing `ROLLBACK` handler (`apply.ts:147-163,193,214`). In `cli.ts` it runs before any upload or write. The change loses the full per-record BLOCK report on an unbootstrapped database, which is the intent.
- `.dockerignore`: the `seed` pattern matches only the context-root `seed` (not `apps/api/prisma/seed`), `!seed/rooms` re-includes the 28 KB of templates; BuildKit (what `docker compose build` uses) supports exceptions under an excluded directory. The api Dockerfile `COPY seed/rooms ./seed/rooms` and the runtime copy are consistent; worker and api share this image; `web.Dockerfile` copies only manifests, `packages`, `apps/web`, the Caddyfile, so it is unaffected (the extra 28 KB in its context is harmless). I did not run a docker build; judged by reading.
- `.env.production.example` comment is accurate.

## Runbook and docs

- Ordering is right: deploy (2), then bootstrap (2.1), then importer preflight (3). The `ls` precheck guards against an image that predates the bootstrap, and `tee` plus `PIPESTATUS[0]` reports the real exit code.
- Needed edits: finding 1 (admin flag, recreate note), finding 4 (wording of "before the first write", `--expect-database`), finding 7 (password character set). `docs/ops/deploy.md` and `deploy-ai-server.md` 4.1/4.2 are consistent with the code.
- `deploy-ai-server.md` 4.1 says "only if `ADMIN_EMAIL` and `ADMIN_PASSWORD` are set": after finding 1 it should say what happens if only one is.

## Summary of what to change before step 2.1

1. Add an explicit admin switch (`--no-admin` or opt-in `--create-admin`) and update the runbook (finding 1).
2. Make the default-password and length refusals unconditional in the bootstrap (finding 2).
3. Verify one default per audience in the database after seeding; demote others in `--sync-plans` (finding 3).
4. Move the existing-user check into the preflight and add `--expect-database` (finding 4), or correct the claims.
5. Then findings 5 to 9 as time allows.

## Verification (round 2, 2026-10-28)

Read-only again. Checks: `pnpm --filter @keyif/api typecheck` clean; full api `vitest run` 39 files / 572 tests pass (includes `bootstrap.spec.ts`, 16 cases, and the auth and entitlements specs). `run-bootstrap.cjs` was not re-run (it creates a scratch database); its 42/42 is the implementer's report, and I read its header and the compiled-run setup (lines 27-28, 130-132, 226-250).

| # | Finding | Status | Evidence |
| --- | --- | --- | --- |
| 1 | Half-set / placeholder `ADMIN_*` aborts the run; no way around | **Fixed** | `bootstrap.ts:46-49`: `ADMIN_*` are read only with `--create-admin`; without it they are ignored whatever they hold. Runbook 236-242 says so, explains that `exec` sees only the creation-time environment, orders "plans first, admin later", and warns about `docker inspect` and the `$`/` #` compose pitfalls (finding 7 lines). |
| 2 | Password rules gated on `NODE_ENV` | **Fixed** | `admin.ts:26-36`: default password, `<...>` placeholder, 12-character minimum and e-mail shape are unconditional. `NODE_ENV` is no longer an input of `assertAdminAcceptable`. |
| 3 | Default uniqueness only against the code list | **Fixed** | `plans.ts` `assertOneDefaultPerAudience` counts defaults per audience in the database after seeding and throws on 0 or 2+; `--sync-plans` demotes other defaults of the audience (`updateMany ... code: { not }`). `auth.service.ts:564-567` and `entitlements.service.ts:171-174` now use `orderBy: [{ sortOrder: 'asc' }, { createdAt: 'asc' }]`: deterministic, and no regression (same filter, only an added ordering; `createdAt` and `sortOrder` exist on `PlanDefinition`, typecheck and specs pass). The built-in defaults have `sortOrder` 0, so with a hand-made second default the built-in one wins only if the other has a higher `sortOrder` or is newer. |
| 4 | Refusals after writes; DB name checked late | **Fixed** | `bootstrap.ts:60-74`: `preflight` is async and read-only: pure checks, `current_database()` against `--expect-database`, then `assertAdminTarget` (non-admin account on `ADMIN_EMAIL`). Writes start only after it returns (`runBootstrap` 82-87). The remaining after-write refusal is the default-count check, documented (runbook 244). |
| 5 | Room template semantics | Open, accepted | `roomTemplates.ts` unchanged: still overwrites differing rows, `deletedAt: null` still resurrects, no transaction. Low; acceptable if documented (not seen in the diff of the runbook). |
| 6 | Compiled path not exercised | **Mostly fixed** | The runner now runs `dist/bootstrap/cli.js` built with tsc into an image-like layout (`<tmp>/app/api/dist`, `<tmp>/app/seed/rooms`) with plain node, so the upward directory walk and the module graph are covered. Residual: it is tsc output, while `nest build` uses swc (I compiled `cli.ts` and `roomTemplates.ts` with swc in round 1 and saw no problem). Not blocking. |
| 7 | Error output and env details | **Fixed** | `refusal.ts`: only `Refusal` messages are printed as is; any other error is printed as name plus Prisma code with "details withheld", so no argument or hash can reach the tee'd evidence file. Compose env-file character advice is in the runbook. |
| 8 | Dev seed promotes / overwrites | **Fixed** | `seed.ts:42-47` throws when `NODE_ENV=production`. |
| 9 | Nits | Partly | `assertAdminAcceptable` lost the redundant `[<>]` test; the others (placeholder shapes, `num` validation, pre-run counts) were optional. |

### New findings in this round

1. **Low, docs/ops/deploy-ai-server.md:128 — wrong command.** `pnpm --filter @keyif/api seed:bootstrap -- --expect-database <name>` fails: this pnpm forwards the literal `--`, and `parseArgs` rejects it (verified: output `tsx prisma/seed-bootstrap.ts -- --bogus` then `Unknown argument: --`, exit 2, no database touched). Without the `--` it works (`... seed:bootstrap --bogus` reaches `Unknown argument: --bogus`). Fix: drop the `--` in the doc, or have `parseArgs` skip a bare `--`. It fails safe, but this is the documented dev-machine path.
2. **Nit, `plans.ts` create-only:** when an admin default already exists, the bootstrap still inserts `user_free` with `isDefault: true`, then `assertOneDefaultPerAudience` throws after the write, leaving two defaults (now deterministic through the `orderBy`, and the message tells the operator what to do). Creating the missing built-in plan with `isDefault: false` when another default exists would avoid the intermediate bad state. Optional.

### Verdict: APPROVE

Findings 1 to 4 and the security-relevant lower findings (2, 7, 8) are fixed and covered by the spec and, per the implementer, by the runner. Fix new finding 1 (one line in `deploy-ai-server.md`) with the next doc touch; it is not a reason to hold the live run, whose runbook command (`c exec -T api node /app/api/dist/bootstrap/cli.js --expect-database keyif`) is correct.
