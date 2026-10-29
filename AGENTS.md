# Working agreement (catalog-v2 window)

The owner (Ulaş) set up this window on 2026-10-22 to run the catalog-v2 app changes with the same
workflow as the main orchestrator session. Current user instructions take precedence; verify live
state instead of trusting old summaries.

## Communication and decisions

- Talk to Ulaş in Turkish, briefly and concretely. Technical specs and task docs in English under
  `docs/tasks/catalog/`.
- Surface critical product, architecture, privacy, licence, cost and destructive decisions before
  acting. Carry out already-authorised routine work without asking again.
- Report outcomes with evidence; never claim a test, deploy or manual check passed without it.

## Delivery workflow

- For each substantive change: verify the code, write a concrete spec, have an architect sub-agent
  review it, implement (delegate to the Codex pane in this window when useful), review with the right
  reviewer sub-agents (code, web/editor, API, security), fix, run checks, commit locally.
- Split large tasks into reviewable parts. One spec per ClickUp subtask (below) or smaller.
- Commits end with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.
- No push or PR until the owner authorises it. This branch targets `main` (the live test env at
  renoda.app deploys `main`), so keep it independent of the unpushed M7/M8 branches.
- Do not post to ClickUp or contact teammates without explicit authorisation, except updating the
  catalog-v2 subtasks listed below with status notes.

## Scope: ClickUp "Katalog v2" (parent z8tj1hpghh), list Senior-Project

1. z8tj1hpghk — one category tree for everything; editor rail tools become filters of it.
2. z8tj1hpghm — surface finishes (paint, parquet, tile, wallpaper) as vendor products.
3. z8tj1hpghn — doors, windows, curtains as products bound to openings.
4. z8tj1hpghp — seed (~266 curated) + live catalogue import (all ABO, ~7,500). The **assets, manifests
   and import data are produced by the main orchestrator window**; this window implements the repo
   code (seed gate, importer, schema/API support) once the main window hands over the manifest.
5. z8tj1hpghq — Blender headless working in the live composition (ai-server).
6. z8tj1hpghr — image-to-3D (fal.ai SAM 3D) in the app for vendors/admin.
7. z8tj1hpght — skirting presets (material, profile, per wall).
8. z8tj1hpgxy — stretchable products (radiator, curtain, blind, worktop, LED strip): end caps +
   repeated middle slice.

Plan and findings: `docs/tasks/catalog/CV2-00-catalog-plan.md` (copy of M8-22 from the M8 worktree).
Handoff and environment: `docs/tasks/catalog/CV2-01-handoff.md`.

## Codex orchestration takeover (2026-10-23)

- Current durable context: `docs/tasks/catalog/CATALOG-CODEX-HANDOFF-2026-10-23.md` and its source
  index. Original transcripts and inherited WIP are retained; verify live state after compaction.
- `renoda:catalog-codex`: %45 left orchestrator, %46 upper-right implementation Codex, %47 shell.
  Original `catalog` %29/%30 conversations and %31 dev node process remain; no new work to %29/%30.
- Verify target window/pane/path/prompt before every dispatch. Send literal text and Enter in separate
  tmux commands and capture to confirm Working. Do not use `/new` or restart shared daemons.
- Independent architect and reviewer sub-agents remain required. Attribute inherited Claude work
  accurately; new Codex-only work must not be credited to Claude merely because of the old trailer rule.
- E2E ports are API 3101 / web 5274 with `keyif_catalog_e2e`, Redis DB 6 and `keyif-catalog` bucket.

## Claude orchestration resumed (2026-10-24)

- Owner instruction 2026-10-24: Claude in `renoda:catalog %29` takes the catalogue orchestration back
  from `catalog-codex %45` (stopped at its Codex usage limit after the 03b3c architect report).
- catalog-codex window closed 2026-10-24 after CV2-03b3c1 (75ed387) with all panes idle (owner
  allowed). Implementation Codex is again %30 in `renoda:catalog`.
- Codex weekly quota exhausted 2026-10-25 (resets 2026-10-30 20:56). Owner: use Codex until it runs out,
  then continue with Claude implementation agents under the same review/commit workflow.
- Panes (2026-10-25): `renoda:catalog %31` is now the owner's SSH pane to `ulas@ai-server` (owner
  allowed its use; server tmux session `catalog-inspect` runs the CV2-05a inspection); the catalogue
  web dev server (5273) runs in `renoda:node %71` (owner allowed a new pane there; M8 panes untouched);
  API 3100 is a separate long-running process. %31 dev node process and M8 services stay untouched.
- Same workflow and attribution rule as above: commits orchestrated from here carry the Claude
  trailer; earlier Codex-only work is not re-attributed.

## Codex orchestration resumed again (2026-10-25)

- Latest owner instruction: Codex takes orchestration back after Claude's weekly limit. Historical
  pane assignments above are retained as history; verify live state before every operation.
- Observed `renoda:catalog-codex`: %80 orchestrator, %81 implementation Codex, %82 shell.
  `renoda:catalog` %29 Claude and %30 prior implementation are quota-stopped; retain their histories.
  New work goes through the current verified pane or independent agents, not the stopped sessions.
- Inherited CV2-07b closed in 99e0291 after independent code/web acceptance and actual isolated
  worker/API/web E2E (2/2 mobile+desktop); evidence: CV2-07b-validation.md. No application WIP remains.
  CV2-08a1 support-capability metadata is committed in8b8ac01 (CV2-08a1-validation.md);
  08a2 engine and 08b editor follow separately.
- %31 remains the owner's SSH connection; catalogue web dev is %71. Preserve both and M8 services.
  The completed pre-A-04 inspection is rehearsal evidence; authoritative assets await A's final set.
- On 2026-10-26 the old API3100 watcher was found stopped (cause unknown). The catalogue-only API
  watch was restored in `catalog-codex %82` with reviewed local keyif_catalog/Redis3/bucket settings;
  API3100 and web5273 returned200. %82 is now a running dev service, not an idle shell: preserve it.
- Durable second-takeover context: docs/tasks/catalog/CATALOG-CODEX-HANDOFF-2026-10-25.md.
  Keep actual authorship: inherited 07b includes Claude implementation/orchestration; later Codex-only
  work is not falsely credited to Claude. No push/PR/deploy/R2/live DB permission is added.

## Claude orchestration resumed (2026-10-26)

- Owner (2026-10-26): Claude in `renoda:catalog %29` takes orchestration back from `catalog-codex %80`
  (Codex had taken over while Claude's quota was exhausted). Continue from Codex's verified state.
- `catalog-codex %80` (former orchestrator) stays idle: no new dispatch. `%81` remains the
  implementation Codex (holds the 08a2 context). `%82` is the running catalogue dev API watch (3100) —
  never send shell work there. `%71` web dev, `%31` owner SSH, `%30` old implementation history.
- Authorship stays truthful: Codex-only work keeps its own record; Claude-orchestrated commits carry the
  Claude trailer.
- Owner (2026-10-26): finish CV2-08a2 in `catalog-codex %81`; after that, new implementation goes back
  to this window's `%30` (normal flow).

## Workspace and isolation

- Worktree `/Users/ulasctmac/projects/keyif-catalog-v2`, branch `feature/catalog-v2` (from
  `origin/main` e1190a9). Do not touch `keyif`, `keyif-editor`, `keyif-mobile` (M7) or
  `keyif-mobile-m8` (M8) or their running servers (tmux window `renoda:node`).
- Local dev DB for this worktree: `keyif_catalog` (e2e: `keyif_catalog_e2e`). Never run migrations,
  seeds or e2e against `keyif_mobile`, `keyif_mobile_e2e` or `keyif_editor`.
- Ports: API 3100, web 5273, Redis DB 3 (e2e Redis DB 6), MinIO bucket `keyif-catalog`. Ports 3000,
  5173 and 8081 belong to the M8 servers.
- Inspect any script before it writes to a database or storage.

## Server and data rules

- The ai-server is reached only through the owner's SSH pane; never use sudo; never unlock the
  encrypted container; never view training videos/frames under `~/renoda-veri`.
- Live (renoda.app) changes only through PRs merged to `main` and `infra/deploy.sh origin/main`,
  after a manual backup when data is touched, and only with the owner's go.
- fal.ai: only the models the owner named (`fal-ai/sam-3/3d-objects`); ask before any other paid
  endpoint. Key lives in `~/.config/renoda/fal.env`, never in chat, logs or commits.
- No GPL/AGPL dependencies in the shipped app. Licence of every third-party asset is recorded.

## Owner decisions 2026-10-27

- Live writes for the catalogue seed/import (CV2-05b–05e: R2 and the live DB) are approved by the owner;
  still only through `main` + `infra/deploy.sh origin/main`, after a manual backup. Push/PR timing is confirmed
  with the owner when that step is reached.
- New work goes to Codex panes in this window; independent catalogue subtasks may run in parallel in a separate
  Codex pane without waiting for the seed track. The orchestrator conserves its own Claude limit
  (`/Users/ulasctmac/agent-workflow/ORCHESTRATOR.md`; resources in `docs/tasks/catalog/ORCHESTRATOR-RESOURCES.md`).
- ClickUp: status notes for completed tasks in both the mobile (M7/M8) and catalog-v2 plans are authorised.
- The owner's SSH pane may be used for scp to/from `ulas@ai-server` (the bundle upload went this way).
