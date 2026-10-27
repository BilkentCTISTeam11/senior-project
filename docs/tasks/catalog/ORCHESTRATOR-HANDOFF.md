# Orchestrator handoff — catalog-v2 window

Updated 2026-10-27 10:55 +03 by the Claude Opus orchestrator (`renoda:catalog %29`). Read with `AGENTS.md`,
`ORCHESTRATOR-RESOURCES.md` and `/Users/ulasctmac/agent-workflow/ORCHESTRATOR.md`. Verify live state first.

## Goal and authority
ClickUp "Katalog v2" (z8tj1hpghh). Local commits on `feature/catalog-v2` only; no push/PR/deploy/R2/live DB.
ai-server only through the owner's SSH pane `%31` (no sudo, never `~/renoda-veri`); fal.ai only
`fal-ai/sam-3/3d-objects`; extra model budget 0.

## Repo
Worktree `/Users/ulasctmac/projects/keyif-catalog-v2`, branch `feature/catalog-v2`, HEAD `9244e34`.
Never commit A's untracked `docs/tasks/catalog/CV2-03-assets-handoff.md` and `docs/tasks/catalog/assets/`.

## Done (committed)
08b `da84242` (surface placement, isolated e2e 2/2); 05a5 `41a835d` + `c54b064` (A-09 adapter, a09 CLI incl.
`a09-parse`, runbook §6); 05a6 `6ac0b64`/`90cbd56` (owner-approved SAM equivalents); 05a7 spec `db80bd0`,
discovery + base expectations `8b04fce`; 05a7b `9244e34` (supplement merge).

## Owner decisions 2026-10-26 (in CV2-05a5 §4, CV2-05a6, CV2-05a7 D1–D9)
Measured approved_nominal for SAM/fixtures; deviation never blocks; SAM never stretched/rejected by %, uniform
scale to an approved real equivalent (AC = Arçelik 12550 0.9 m, tankless water heater, Sony TV);
abo-B0857JPHNF dropped (equivalents exist), no ABO worker-mobile; 2 fixture hobs join as SURFACE `ocak`;
equivalent names/URLs internal only.

## Active
- 05a7a (Codex %30, tools/catalog-cv2: fit-explicit-scale, run-cv2-05a7, supplement builder, tests) and 05a7a2
  (render-room-cv2.py): delivered uncommitted; independent code + security review pending (Opus reviewers hit the
  session limit; re-dispatched to Sonnet reviewers 2026-10-27).
- K9 read-only parse of the real final-v1: bundle built from `9244e34`
  (`/tmp/cv2-05a-owner-build-Lsnsnt/bundle/catalog-inspector-97861069c2161d38.cjs`, sha256 `97861069…3828`);
  waiting for the owner's scp to `catalog-inspect/`. Pins (verified vs A's committed HASHES.txt): manifest
  `0ae2cb32d36c4c13d545fe93c4d0ad3b6dbcdf42bbe85e955fa74c14427a1f0f`, COMPLETED
  `acd6ee7d81de7fb25fb6a209883c452bcd7368256191c3e42cf724e23f3e379b`; image `sha256:84202a62…7ac`.

## Next
Reviews → fixes → commit 05a7a/a2 → K9 parse (runbook 6.1) → 05a7c server run with owner gates G1/G2 (private
phone contact sheet) → 05a7d revision-3 freeze (K6 counts, K1 overrides incl. basin-countertop-rect→lavabo).
Later: CV2-09 (recessed), CV2-03 surface admission, CV2-04 openings, 05b–05e.

## Open / not run
Real Blender render of render-room-cv2.py not run (needs synthetic visual check on the server). Web dev 5273 not
running (node window gone). ClickUp status notes not posted for 08b/05a5.
