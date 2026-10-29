# A-08a — Reconcile the final evidence universe before manifest assembly

Status: in-progress root analysis; adjacent worker stopped at quota after reading the task. Root owns both report outputs now; do not resume them in pane78. Architect approves diagnostic reconciliation, not final promotion.
No product/tool implementation. Worktree `keyif-mobile-m8`,
branch `feature/mobile-m8`, base HEAD `83ceab9`. Orchestrator and current report author: root Codex. Adjacent pane `%78` is waiting for quota.

## Goal

Produce an exact, traceable inventory of which source IDs have each required gate and which remain
unresolved. Never equate 253 staged/numeric-pass outputs with253 accepted assets. Preserve the
previous workflow and completed executions; do not rerun batches.

## Ownership

You own only `docs/tasks/mobile/A-08a-evidence-reconciliation-report.md` and
`docs/tasks/mobile/A-08a-evidence-reconciliation.json`. You are sharing the codebase with other
agents; do not revert or edit their changes. No implementation edits, commit, push or B-worktree
changes. Other untracked handoff/source-audit files predate this task and remain untouched.

## Sources to inspect

- `ETIKETLEME-HANDOFF-2026-10-25.md`, A01 spec, A04 cohort task/results/contracts, A03 prior review
  ledgers, A05/A05b verification reports, `A-07-root-visual-review-2026-10-25.json`.
- Local copies of actual A06 and A07 metadata:
  `/private/tmp/keyif-a07-takeover/{results,observations}.jsonl`.
- `/private/tmp/keyif-a01-results/photo-contract251-v3.jsonl`, source/photo/numeric audit files in
  docs, and `/private/tmp/keyif-a01-{server-public-inventory,public-asset-metadata}.json` if present.
- Original public scratchpad (read files selectively):
  `/private/tmp/claude-501/-Users-ulasctmac-projects-keyif-mobile/be726a9a-0a73-4e64-9783-774a58e8f050/scratchpad`.
  Public metadata includes `seed-curated-abo.json`, `sam3d-final/server/manifest.jsonl`,
  `sam3d-abo-jobs.json`, `fixtures/…/manifest.jsonl`; list exact source artifact hashes used.
- Read-only B interface docs:
  `/Users/ulasctmac/projects/keyif-catalog-v2/docs/tasks/catalog/CV2-05a4-a04-origin-policy.md` and
  CV2-05a manifest gate. Do not edit B or send its sessions messages.
- `tools/catalog-assets/manifest.py` is an existing gate, not permission to bypass missing evidence.

## Required report

1. Exact ID partitions and source-set counts. Root has verified that the three original A03 pilots
   `abo-B00BBDF500`, `fixture-door-flat-oak-900x2100`, `washer-front-white` are absent from both the
   A04 263-item contract set and A06 253 results. Determine this omission's implications without
   running repairs. Separate original266 cohort, shelf substitution, original33 SAM feasibility,
   three owner-dropped SAM holds, ten A04 binding quarantines and other numerical failures.
   Never invent a neat253+10+3 partition if the IDs do not prove it.
2. Per-current-ID evidence availability and authoritative artifact paths/hashes: primary, A04,
   A06, finalhash render, visual decision, mobile (including2null warnings), source photos and
   licences, identity/family/variant, neutral Turkish content, taxonomy, scale basis and mount/front.
   State `not_checked`, `missing` or `conflicting` explicitly. Do not fill missing facts by guessing.
3. Reconcile root's earlier category overrides against stale metadata. Example B00TOAN7YI still
   appears as gardirop in A06 but the earlier visual ledger proposes dolap. Full-bed GLBs must not
   falsely count as isolated headboards, empty planters must not count as plants. Do not globally
   override the current catalogue tree or silently change accepted product decisions.
4. Preserve root's three fresh appearance holds: B07B4SC2KW/B07B4Z9BS4 glass absent/invisible,
   B076VG6LF3 visible brand. No automatic material/texture edits or permanent drops.
5. Minimal next implementation spec recommendation, prioritising missing evidence and avoiding
   needless reprocessing. Output counts are diagnostics, never import_ready or accepted manifests.

## Limits and verification

No SSH, network/download, paid model calls, DB/storage/service operations, private training
pixels, credentials or broad conversation log dumps. No generated acceptance approvals.
Use deterministic stdlib/local tools for analysis; do not install dependencies. Parse the output
JSON and independently recompute key partition totals, verify no duplicate IDs and run
`git diff --check`. Report actual checks and unresolved source gaps in Turkish to the orchestrator.
Stop after these two reviewable artifacts; implementation requires a separate reviewed spec.

## Architect closure — 2026-10-25

Independent architect: NO-GO for final accepted/import-ready assembly; GO for bounded reconciliation.
The current analysis-only scope needs no new executable. Add these diagnostic requirements:

- The B origin-policy document records its decision; do not claim the B gate/adapter already
  implements it. Inspect actual schema/gate before reporting compatibility.
- B currently treats missing mobile as a blocker; preserve A's nullable-mobile fact as an explicit
  policy conflict, without copying primary bytes or inventing a pending-derivation marker.
- B nominal basis /5% or5mm tolerance may differ from A02's older10% gate. Report exact values;
  do not retarget or infer a manufacturer's measurement from bounds.
- Snapshot hashes for any B leaves/roles/selection/family/basis artifacts inspected. List unknown
  artifacts as missing instead of treating untouched documents as operational evidence.
- Verify earlier exact-hash evidence for the85 preserved primaries where local bytes are available;
  otherwise mark not_checked. Bind each fresh review to its indexed receipt and image/sheet hashes.
- No silent selection shrink. A later A08b promotion tool must be separately specified/reviewed,
  enforce complete lineage, and keep seed_admissible false if any requested item is absent/blocked.
