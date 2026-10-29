# Orchestrator resources — catalog-v2

Updated 2026-10-27. Read with `ORCHESTRATOR-HANDOFF.md`, `AGENTS.md` and
`/Users/ulasctmac/agent-workflow/ORCHESTRATOR.md`. No credentials here. Observed branch
`feature/catalog-v2`, HEAD `ca534b4`; verify live state before work.

## Current dispatch policy

Owner decision 2026-10-27: **new work goes to Codex**, choosing model and reasoning effort to fit the
specific task. Claude agents may finish work already started; the uncommitted CV2-09b2 review fixes
are one such task. Independent architect and appropriate code/web/API/security reviewers remain
required by the working agreement. Claude in %29 coordinates; do not infer fresh quota/reset amounts
from old records. Extra model budget is 0; Qwen remains disabled per workflow policy.

## Panes and services

Local `tmux list-panes` observed these panes on 2026-10-27; state can change. Verify pane/window/path/
prompt before each dispatch and capture Working; send text and Enter separately. Do not use `/new`,
restart shared daemons, or send work to service/owner panes.

| Pane | Role | Current boundary |
| --- | --- | --- |
| `renoda:catalog %29` | Claude orchestrator | Catalogue coordination and already-started Claude work |
| `renoda:catalog %30` | Codex worker | Available for task-fitting new work after verifying prompt/state |
| `renoda:catalog %87` | Codex worker | Independent task capacity; verify prompt/state before dispatch |
| `renoda:catalog %31` | Owner SSH to `ulas@ai-server` | Owner-authorised server work/scp only; never sudo or `~/renoda-veri` |
| `renoda:catalog %86` | Web dev node | Port 5273; preserve, do not send shell work |
| `renoda:catalog-codex %82` | API dev node/watch | Port 3100; preserve, do not send shell work |
| `renoda:catalog-codex %80/%81` | Historical Codex panes | Preserve histories; %80 is not a new dispatch target |
| `renoda:etiketleme-mağaza %72–%74` | Other worktree | Do not touch |

Pane process names were observed, not agent availability or current task completion. Inspect the pane
before using it. Server `catalog-inspect` contains P `a09-20261027T131243Z` and S
`a09-20261027T135455Z`; 05a7c run 3 is in `~/catalog-assets/cv2-05a7-20261026`, with run1/run2
superseded directories retained. No server state was changed for this handoff.

## Local isolation and evidence

Catalogue dev: `keyif_catalog`, API 3100, web 5273, Redis DB 3, bucket `keyif-catalog`. Reviewed
isolated E2E only: `keyif_catalog_e2e`, API 3101, web 5274, Redis DB 6, same dedicated bucket;
inspect DB/storage scripts and cleanup before execution. Never target M7/M8/editor databases or
servers. Current 09b2 validation logs include isolated runs, while review fixes remain uncommitted;
check `CV2-09b2-validation.md` and `CV2-09b2-review-code.md` for the actual state.

Primary evidence: `CV2-05a7-validation.md` final run 3 and K9, `CV2-05a7d-validation.md` P/F/S,
`CV2-09a1-validation.md`, `CV2-09a2-validation.md`, `CV2-09b1-validation.md`. The 05a7d S has six
category-role blockers pending the owner; the 267-selection count is FYI. No push/PR/deploy is
implied. Live seed/import writes have the narrower existing owner approval described in the handoff.
