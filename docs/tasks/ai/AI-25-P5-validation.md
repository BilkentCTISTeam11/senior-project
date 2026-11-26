# AI-25 P5 validation (sections 1–3)

Implementation scope: offline conversation grading, a 30-scenario opt-in harness, and cache/cost instrumentation.
No live provider call or database connection was made during this implementation. No database, migration, server,
commit or push operation was performed.

## Offline evidence

The scripted suite uses the real `ChatService` and catalogue tool registry with in-memory persistence and a finite
fake model. It checks multi-turn and cross-conversation grounding, Turkish linked prices, escaped product/vendor
injection strings, discarded review fields, tool/delegate limits, fast/anonymous capabilities, and request-only photos.
Negative grader cases deliberately identify invented links, cards and prices. These tests establish server boundaries;
they do not measure a real model's injection resistance, helpfulness or language quality.

The default unit/e2e configs exclude `test/live/chat-eval/`. The CLI supports only `--dry-run [--judge]`; it does not
load the app, a provider key or a DB client and does not write run artifacts. The separate future live suite imports
the existing guard first, requires explicit opt-in and checks both the URL and actual database name. It never creates
or seeds a database. The cached config URL must match the checked eval URL before Prisma is constructed; a shared
live-spend file that is not fresh zero is refused without resetting it. Missing fixture catalogue, customer/plan, store or owned design prerequisites fail closed.
The original synthetic room illustration has an adjacent CC0 provenance/license; no private photo is a fixture.

## Cache changes

- SDK tool definitions are sorted by name without mutating the registry. Within the same capability/model cohort,
  the frozen prompt and tool prefix remain byte-identical across changes to open design context.
- `stableSystemBlocks` ends the cache breakpoint at the frozen `CHAT_SYSTEM` block. The per-request design UUID follows
  that breakpoint. There are no dates, user plans or catalogue values in the frozen system instructions.
- Existing history cache markers are removed. A text-only request marks only its newest user block. If any image is
  present, no message cache marker is emitted, including when a text block follows the image. The frozen system can
  still be cached; image bytes are not part of a marked message prefix.
- Fast-tier requests now omit owner/commerce/delegate tools. Forced calls absent from the advertised capability list
  return an error without invoking those executors. Authenticated photo style search remains a public-catalogue tool.

## Cost measurement

Actual average USD/message for fast, balanced and strong: **not measured** (live calls prohibited).
Actual cache-read share for fast, balanced and strong: **not measured** (live calls prohibited).
Zero provider requests means no empirical cache-hit or answer-quality claim can be made.

The harness computes parent-message cost including router, delegate and visual-worker calls; optional judge spend is
separate but shares the run cap. Cache-read share is cache-read input divided by fresh + cache-read + cache-write input
(excluding output). Reports also separate cache metrics by actual model tier. Admission uses the remaining run budget
before each paid call; the default run cap is USD 1.00. Dry-run estimates are planning assumptions, not measured spend
or a bound on a multi-tool conversation.

## Repository/spec differences

- `guard.ts` imports Vitest, so a standalone dry-run CLI cannot import it. The real opt-in `eval.live.ts` reuses it;
  pure planning/guard helpers serve the CLI without initializing Vitest, config, the provider or Prisma.
- The existing eval DB guard accepts `keyif_ai_eval*`; chat evaluation additionally requires exactly `keyif_ai_eval`.
- Existing catalogue fixtures do not supply every P1–P4 prerequisite. This task adds no seeding or DB creation; the
  future live path verifies prerequisites rather than silently manufacturing production-like accounts or designs.
- Catalogue tools do not expose review text. The injection regression verifies that unsolicited review fields are
  discarded, while exposed product/vendor strings stay inside the escaped untrusted-data envelope.
- Live cost tuning is intentionally deferred by the no-live-call instruction; only instrumentation, deterministic
  cache fixes and labeled estimates are validated here.

## Commands and final results

Verified 2026-11-09 in `feat/ai-chat`:

- `pnpm lint`: exit 0.
- `pnpm typecheck`: exit 0 (API, web, worker, mobile and shared packages; includes the live runner source).
- `cd apps/api && pnpm exec vitest run --maxWorkers=2`: exit 0; **168 files / 2550 tests passed**.
- Offline conversation/grounding suite: 18 tests passed. Pure runner safety/reporting suite: 14 tests passed.
- `pnpm --filter @keyif/api eval:chat --dry-run`: exit 0; **30 scenarios / 34 turns**, judge off,
  default cap **USD 1.00**, planning estimate **USD 0.56270**.
- `pnpm --filter @keyif/api eval:chat --dry-run --judge`: exit 0; judge planned but not called,
  planning estimate **USD 0.69870**.
- Both dry runs succeeded with `CI=1`, `RUN_AI_LIVE=0`, an empty Anthropic key and deliberately invalid DB URLs.
  They printed the scenario list and estimates, made no calls or DB connections, and created no run report directory.
- `git diff --check`: exit 0.

Estimation assumptions: repository versioned pricing, default configured model IDs, auto assumed balanced,
5000 fresh input + 700 output tokens and one call per message; optional Sonnet judge 1000 input + 200 output.
Tool loops, routing, delegation, photo work and actual cache behavior can differ. These values are not live measurements.
The script uses `node --import tsx` because the `tsx` CLI's IPC socket was blocked by the local sandbox; no dependency
was added and no sandbox permission was requested.
