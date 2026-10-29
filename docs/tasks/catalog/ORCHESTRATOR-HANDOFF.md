# Orchestrator handoff — catalog-v2

Updated 2026-10-27. Read with `AGENTS.md`, `ORCHESTRATOR-RESOURCES.md` and
`/Users/ulasctmac/agent-workflow/ORCHESTRATOR.md`. Verify HEAD, worktree and pane state before dispatch.
Worktree `/Users/ulasctmac/projects/keyif-catalog-v2`, branch `feature/catalog-v2`, observed HEAD `ca534b4`.

## Active and next

- **CV2-05a7d:** authoritative step S is **not seed-admissible**: 267 selected, 261 admitted,
  6 `category_role_mismatch` blockers. Await the owner's decision, then make a reviewed committed
  revision and run a new authoritative S. Five `yatak-basligi` are floor-standing but their role is
  wall-only (`abo:B07B4SCPPX`, `abo:B07B4YXNRL`, `abo:B07DBCFNFR`, `abo:B07QBQD99G`,
  `abo:B07QFRSM5D`); `abo:B07K7NYB8K` is a wall-hung `ayakkabilik-portmanto` with a floor-only role.
  S also reports `mobileDerivationPending` 3. See `CV2-05a7d-validation.md` Step S; do not represent
  the frozen selection or S run as accepted. The 267-selection count is FYI, not a separate approval.
- **CV2-09b2:** shader/render work is implemented but **uncommitted**, in review fixes; the Claude
  agent is finishing already-started work. Independent code review `CV2-09b2-review-code.md` is
  ACCEPT WITH FIXES (F1/F2 before commit). Recheck the actual fixes, appropriate reviewers and
  validation before committing; preserve concurrent web WIP. `CV2-09b2-validation.md` records
  earlier isolated browser evidence, not acceptance of subsequent changes. Native WebView remains pending.
- **Next work policy (owner 2026-10-27):** dispatch new implementation/review work to Codex with a
  task-fitting model and effort; Claude agents only finish work already started. Verify the target
  window, pane, path and prompt before every dispatch; never restart shared daemons or use `/new`.

## Completed since `9244e34`

- 05a7 completion tools `e168cad`; staging tools `4ce13a8`, staging/synthetic evidence `9f27fb1`;
  scale accessor fix `d4945b8`, room meshopt bridge `458c18b`. Run 3, final G2 ledger, supplement
  and K9 are recorded in `d1b4984`: K9 parsed 285 records, **268 accepted / 13 quarantined / 4
  rejected**; supplement replaced all 15 (14 accepted, toaster quarantined). Owner passed 14 items at
  G1 (`7c6f8aa`) and G2 (`d4ac9f4`); toaster topology repair is deferred to **05a7e**, not silently
  included. Exact evidence and hashes: `CV2-05a7-validation.md`, final run-3 section.
- Recess specs/decisions: `560f5d4`, `df1673c`, `1cf2f57`, E1/E2 `810cd90`. 09a1 data/API
  `c00a2e1`, 09a2 engine `58f2683`, 09b1 editor `cd7ccd2` are committed and inert behind
  `RECESS_ENABLED` (default off). Do not enable until the reviewed end-to-end enable step.
- 05a7d spec `ac559e7`, proposal P `f563a6f`, selection-r3 freeze `7756073`, S findings `ca534b4`.
  P is informational; S exposed the six blockers above. Details: `CV2-05a7d-validation.md`.

## Owner decisions and server state

- E1: no `recessOriginVerified` column/admin attestation; current validated asset and measured bounds
  plus shape/range govern eligibility, with normalization an upstream guarantee. E2: positive depth
  may be stored while the flag is off; resolved placement remains inert. Other recess decisions D1–D8
  and deferred 09d deck/tap chain are in `CV2-09-architect-review.md`.
- On ai-server, run 3 occupies `~/catalog-assets/cv2-05a7-20261026`; preserved superseded directories
  `cv2-05a7-20261026-run1-superseded` and `-run2-superseded` must not be deleted. In server tmux
  `catalog-inspect`, P evidence is `~/catalog-inspect/a09-20261027T131243Z`, authoritative S is
  `~/catalog-inspect/a09-20261027T135455Z`. The first stopped S attempt is also retained. Do not
  treat historical notes about staging or unrun smoke as the current state.
- Earlier owner decisions remain: measured SAM/fixture nominal dimensions, uniform scaling to
  approved equivalents, no percentage-only rejection, dropped `abo-B0857JPHNF`, and ordinary SURFACE
  hobs. See `CV2-05a5-final-manifest-adapter.md` and `CV2-05a6-sam-equivalents.json`.

## Boundaries

Preserve untracked A handoff `docs/tasks/catalog/CV2-03-assets-handoff.md` and `docs/tasks/catalog/assets/`.
Use only owner's SSH pane %31 for ai-server; no sudo, encrypted-container unlock or
`~/renoda-veri` access. Preserve dev API %82 (3100), web %86 (5273), and other/M8 services. Local
catalogue DB only `keyif_catalog` (isolated E2E `keyif_catalog_e2e`, API 3101/web 5274, Redis 6,
`keyif-catalog` bucket); inspect scripts before any DB/storage write.

Owner approved live seed/import R2 and DB writes for 05b–05e through `main` + `infra/deploy.sh
origin/main`, with a manual backup; push/PR timing and deployment still require the owner's go.
No new push/PR/deploy or live access is authorised by this handoff. fal.ai only the named
`fal-ai/sam-3/3d-objects`; no additional paid endpoint without approval. Status notes for completed
catalog-v2 and M7/M8 subtasks are authorised; do not contact teammates otherwise.

## Update 2026-10-27 18:05

09b2 committed a772333 (all four CV2-09 parts done, inert behind RECESS_ENABLED). Owner widened the role table for the six 05a7d S blockers (0a2d05c): yatak-basligi wall+floor, ayakkabilik-portmanto floor+wall; implementation goes to Codex, then a new S run. Codex weekly limit ~18%: use sparingly.
