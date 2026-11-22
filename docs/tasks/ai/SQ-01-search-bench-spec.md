# SQ-01 — Offline chat search bench (rev 2, after architect review)

Plan: `SQ-00-search-quality-plan.md`. Goal: a repeatable, LLM-free measurement of what chat `search_products` returns, so SQ-02..04
can prove (or disprove) a gain. Mirrors `apps/api/test/placement-bench` (owner-rated sheet, run ids under `out/`).

## Scope

New files only under `apps/api/test/search-bench/` plus one script line in `apps/api/package.json`. **No change under `apps/api/src`.**
The runner never writes to `docs/` or the database.

Files: `runner.ts`, `wiring.ts`, `db-guard.ts`, `arms.ts`, `metrics.ts`, `metrics.spec.ts`, `render.ts` (rate sheet + report),
`merge-judgments.ts`, `tsconfig.json`, `vitest.config.ts` (both copied from `placement-bench`, keep the `@keyif/scene-engine` path alias;
vitest `include: ['test/search-bench/*.spec.ts']`), `queries.json` (exists, drafted separately), `judgments.json` (starts as `{}`).

Script: `"bench:search": "TSX_TSCONFIG_PATH=test/search-bench/tsconfig.json node --import tsx test/search-bench/runner.ts"`.

## 1. Query set — `queries.json`

```json
{ "id": "q017", "class": "colour+category", "text": "bej bir berjer arıyorum",
  "input": { "query": "bej berjer", "category": "berjer", "colours": ["bej"], "limit": 10 },
  "rewrite": "beige accent chair armchair", "notes": "beige accent chairs; armchairs acceptable" }
```

- `input` is exactly the `search_products` tool input (zod `search` in `src/ai/chat/tools.ts`, `.strict()`; it is not exported, so
  define a local `SearchInput` type). A typo'd key makes the tool return an error → the runner must report it (see §3).
- `rewrite` (optional): English catalogue keywords for the `fts-rewrite` arm, precomputed once so the run stays LLM-free.
- `expectEmpty: true` (optional): the catalogue genuinely lacks this.

## 2. Wiring (no Nest context)

tsx/esbuild emits no decorator metadata, so Nest DI does not work under `node --import tsx`. Build objects by hand, following
`test/live/chat-eval/runtime.ts` (do **not** import `test/live/guard.ts`: it imports vitest and throws under `CI`; copy what is needed):

- run from `apps/api`; load dotenv from `apps/api/.env` then repo-root `.env`; `NODE_ENV=test`;
- `config = new AppConfigService(new ConfigService(validateEnv(process.env)))`;
- `prisma = new PrismaService(config); await prisma.$connect()`; db guard (§2.1);
- `products = new ProductsService(prisma, config)`; `tools = new ChatTools(products, prisma)` (no design tools);
- always `prisma.$disconnect()` in `finally`.

`metrics.ts` imports nothing from `src` (its spec needs no DB).

### 2.1 DB guard (same strength as `test/live/eval/db-guard.ts` — reuse it if importable without vitest, else copy)
Check the **final** `DATABASE_URL` (a shell export overrides dotenv): local host only (localhost/127.0.0.1/::1); reject libpq query params
`host`, `hostaddr`, `dbname`, `options`; database name = `keyif_ai_chat` or `SEARCH_BENCH_DB` matching `^keyif_ai_[a-z0-9_]+$`; after
connecting verify `SELECT current_database()` equals it. `--run-id` must match `^[a-z0-9._-]+$`.

## 3. Arms

```ts
interface ArmResult { ids: string[]; total: number; widened: string[]; error?: string }
interface SearchArm { id: string; search(q: BenchQuery): Promise<ArmResult> }
```

- `fts`: `tools.execute('search_products', q.input)`. Ids from `result.products` (already in rank order, visibility re-checked).
  `total` and `widenedSearch` are only inside `result.content`: strip the `<UNTRUSTED_DATA>\n…\n</UNTRUSTED_DATA>` envelope and
  `JSON.parse` it.
- `fts-rewrite`: same, with `input.query` replaced by `q.rewrite` (skipped for queries without `rewrite`).
- Later arms (`fts-enriched`, `hybrid`) plug in without changing the runner.

**Errors:** `result.is_error` (e.g. `CATALOG_UNAVAILABLE`, `QUERY_REQUIRED`, `INVALID_TOOL_INPUT`) is never a zero result. Record
`error`, list it in the report, and exit non-zero if any query errored (after writing the outputs).

## 4. Run

`pnpm --filter @keyif/api bench:search --run-id <id> [--arms fts,fts-rewrite]`

- One warm-up call, excluded from latency. Then per query × arm: run and time it.
- Hydrate every returned id once via prisma/`ProductsService.cardsByIds`: name, category id/slug/name, price, currency, dims (metres),
  colours, styleTags, thumbnail, **family id**. Load `categories(id, parent_id, slug)` once for subtree checks.
- Output in `out/search-bench/<runId>/`: `results.json`, `metrics.json`, `report.md`, `rate.html`.
- Run metadata in `metrics.json`: git sha, DB name, catalogue fingerprint (product count, max `updated_at`), `RECESS_ENABLED`,
  `MODULAR_ENABLED`, arms, timestamp. Note in the report: category-only ordering uses `place_count`/`view_count`, so reruns can
  drift when local browsing changes them.

## 5. Judgments — `judgments.json` (committed, grows over runs)

Keyed by **family**: `{ "q017": { "<familyKey>": 2 } }`, where `familyKey` = family id when the product has one, else `p:<productId>`.
`list()` collapses families and may pick a different representative per query/arm, so a grade applies to the whole family. Grades:
0 = wrong, 1 = acceptable, 2 = good. Duplicates of one family inside one result list count once (first position).

`rate.html`: one section per query (text, notes, input), a card per **unjudged** pooled family (top 10 of every arm in this run,
de-duplicated): thumbnail, name, category, price, dims in cm, tags; buttons 0/1/2. State in `localStorage` (try/catch); "Export"
downloads `judgments.<runId>.json`. Static file, opens from disk, no network except product thumbnails.
`merge-judgments` (`node --import tsx test/search-bench/merge-judgments.ts <file> [--overwrite]`): merges into `judgments.json`;
existing grades win unless `--overwrite`. Judgments record the run id and catalogue fingerprint they were made on.

Pooling is incremental: when a new arm surfaces unjudged families, they are rated before comparing arms. **Arms are compared only
when `unjudged@10` is 0 for every arm being compared**; the report says so explicitly otherwise.

## 6. Metrics (per query, per class, overall, per arm)

- `p@5`: share of the top 5 with grade ≥ 1; `unjudged@5` / `unjudged@10` reported separately, never counted as wrong.
- `ndcg@10`: graded (gain 2^g − 1); ideal from all judged families of that query (across all arms).
- `zeroResult`: `products.length === 0` (not `total`, which counts only the as-given variant); correct when `expectEmpty`.
- `filterViolations` (must be 0; any is a bug): price outside `priceMin/priceMax` (raw price, no conversion); dims in cm vs
  `maxWidthCm/maxDepthCm/maxHeightCm` with ε = 0.01 cm (`metres*100` floats); category outside the subtree of the requested slug(s)
  (comma-separated allowed) **only when `widened` is empty**.
- `categoryDrift`: share of results outside the requested category subtree when widening happened (expected, reported, not a bug).
- latency p50/p95 ms.

`report.md`: run metadata, overall table, per-class table, errors, filter violations, the 10 worst queries by nDCG with their top 3 names.

## 7. Tests and checks

- `metrics.spec.ts`: p@5, nDCG on a hand-computed fixture, unjudged handling, family dedupe, ε dims check, category-subtree check,
  categoryDrift only with widening, zeroResult vs expectEmpty. Run only this spec (`pnpm exec vitest run -c test/search-bench/vitest.config.ts`).
- `tsc -p test/search-bench/tsconfig.json --noEmit`; eslint on the new files.
- Acceptance: `bench:search --run-id fts-baseline --arms fts,fts-rewrite` on `keyif_ai_chat` writes all four files; the guard refuses
  another DB name and a non-local host.

## Out of scope

LLM calls, `forOpening` / door-window queries, any change to search behaviour, CI wiring.
