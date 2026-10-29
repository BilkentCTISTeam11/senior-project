# A08c — Diagnose three visual holds without modifying assets

Status: ready for bounded read-only analysis in right-upper Codex pane78.
Worktree `keyif-mobile-m8`, branch `feature/mobile-m8`; implementation4cfd8aa, A08b actual
completion results recorded separately. Root remains orchestrator; no final bundle is admitted.

## Ownership and output

You own only `docs/tasks/mobile/A-08c-visual-hold-diagnosis-report.md` and a corresponding
`A-08c-visual-hold-diagnosis.json`. This is diagnosis, not a new repair tool or asset edit.
Others share the codebase; preserve all unrelated files, earlier reports and completed jobs.
No commit/push, SSH/network/download, paid model, new dependency, service/server/Docker run,
application changes or private data. No A01/A03/A04/A06 reruns.

Root has copied and verified exactly three final A06 primary GLBs into
`/private/tmp/keyif-a08c-visual-holds/inputs/<source_id>.glb`.
`/private/tmp/keyif-a08c-visual-holds/inputs.json` provides each actual primary SHA/bytes,
full A06 metadata and public source-photo path. Recheck every input hash before/after analysis.
All are public catalogue assets; never access renoda-veri, credentials or arbitrary unrelated data.

## Cases

1. abo-B07B4SC2KW: four clear glass shades present in the source photo are absent/invisible in
   A07 final renders. Root also checked the1000px front at
   `/private/tmp/keyif-a07-takeover/light4-front.png`.
2. abo-B07B4Z9BS4: clear bowl and bulb envelope absent/invisible relative to source; full front at
   `/private/tmp/keyif-a07-takeover/bowl-front.png`.
3. abo-B076VG6LF3: SOLIMO wordmark remains on clock face. Locate texture/material dependencies and
   candidate pixel rectangles; do not remove any pixels or alter GLB/image bytes.

Public source photos are `/private/tmp/keyif-a01-qa/abo-photos/<ABO-id>-1.jpg`.
Root's exact-hash appearance holds and indexed views are in
`A-07-root-visual-review-2026-10-25.json`. Full14A07 sheets are in original Claude scratchpad
`a07qa/`, as recorded in the latest handoff. Existing A05 implementation/removal spec and
verification reports explain the prior brand-removal method; existing approved rectangles apply
only to their previous AC/fan items and cannot be reused as approval for this clock.

## Required analysis

- Inspect raw GLB JSON, primitives/material/image associations, alphaMode/alphaCutoff/baseColor,
  texture alpha and any relevant extension/shader behavior. Determine whether the glass geometry
  is missing, alpha-masked, transparent, incorrectly exported, or only represented poorly by the
  evidence renderer. Distinguish verified facts from hypotheses. Do not claim browser appearance
  was tested unless a real test occurred; no new server is authorised in this task.
- Read existing renderer code as needed. Do not weaken a gate, change a shader or clear holds.
  Any root-selected future fix needs its own reviewed spec and exact new hashes/renders.
- You may extract existing embedded public image bytes into a new temporary diagnostic directory
  under `/private/tmp/keyif-a08c-visual-holds/`. Record original buffer/image hashes, dimensions,
  material users and alpha statistics. Do not crop, inpaint or otherwise edit the images.
- For the clock, identify every image map carrying the mark and propose exact candidate pixel
  rectangles with an explanation. Root must visually confirm regions before future edits.
- Recommend the smallest justified next action per hold. Keep current hold/import_ready:false.
  Missing evidence is an explicit limitation, not an invitation to guess or rewrite the model.

## Delivery checks

Source GLB/source-photo hashes unchanged; output JSON parses and includes source identity and
evidence references; `git diff --check` passes. State actual commands, limitations, root decisions
needed and proposed next scope. Stop after diagnosis. Report briefly in Turkish to the root.
