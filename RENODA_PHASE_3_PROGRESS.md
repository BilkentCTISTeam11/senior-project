# Phase 3 progress (resume file)

Final report: `RENODA_PHASE_3_IMPLEMENTATION_REPORT.md`.

## Checkpoints
- `16876fc2` Phase 1.
- `0b43c3ff` Owner decisions D3–D5 plus Phase 2, as one coherent commit. They could not be split safely: the Phase 2 extraction from `functionalQuality.ts` moved the functions that D3/D4 had changed into `graph/measures.ts`, so a decisions-only state never existed on disk.
- The local Phase 3 checkpoint includes the final verification handoff below.

## Owner decisions for Phase 3 (2026-12-02)

| Decision | Status |
|---|---|
| Accept the 7 intentional graph differences as the new semantics; keep reporting uncertainty | Accepted. Nothing to change; no enforcement. |
| B2: behaviour-preserving re-point of the 20 parity tables; investigate the other 15 separately; no cycles | Done: 20 + 9 re-pointed, behaviour identical; registry moved to leaf `graph/registry.ts` to avoid a cycle; the rest kept with `// B2 kept` comments (scratch `phase3/b2-report.md`) |
| Strict startup validation of flags, with a clear error message | Done (scratch `phase3/followups-report.md`) |
| 5 cm leg inset is provisional; tuck about 8 cm; conservative pulled-out alternative | Done (scratch `phase3/followups-report.md`) |
| Dynamic TV distance kept; small-TV upper bound evaluated; concave `tvAvailableDepthM`; a preferred-distance miss is never a rejection | Done (scratch `phase3/followups-report.md`) |
| `quality.floor` shadow; `AI_RELATIONS_CONTEXT` off; graph evaluator may become an experimental shadow source | Nothing to change |
| Graph-only extras stay provisional; fix the violation type contract (no ruleId cast) | Done (scratch `phase3/followups-report.md`) |

## Phase 3 tasks

| Task | Status |
|---|---|
| Architecture design | Done: scratch `phase3/design.md` (G/objective.ts, G/objective.config.ts, G/select.ts, API/candidate-pool.ts, 6-level lexicographic key, per-(group, family) cells) |
| M0 type contract | Done: graph/types.ts §6.1 (665-1075), stubs objective/select/config, apps/api candidate-pool.ts skeleton |
| Objective implementation | Implemented (agent A: graph/objective.ts, objective.config.ts) |
| Candidate pool and selector integration | Implemented (B: graph/select.ts; C: candidate-pool.ts; D: pipeline.ts wiring) |
| Flag `AI_GLOBAL_LAYOUT_SCORE=off\|shadow\|experimental` | Implemented (agent C) |
| Tests and benchmarks (GOOD_START_FLOOR acceptance) | Implemented (B: scenario fixtures; D: objective-compare.spec, acceptance) |
| Report | Completed; see final verification handoff. |

## How to resume
1. Run `git log --oneline -3` and `git status --short`.
2. Read this file.
3. Scratch notes live in `/private/tmp/claude-501/-Users-utkukaya/11fb68aa-6cec-472f-9ab3-5df6a7e25769/scratchpad/phase3/` (if it still exists).
4. Rebuild scene-engine before running the API specs: `pnpm --filter @keyif/scene-engine build`.

## Orchestrator resolutions of the design's open questions (2026-12-02, within the owner brief)

| # | Question | Resolution |
|---|---|---|
| O1 | May `experimental` boot in production? | No. Dev and bench only: rejected at startup when NODE_ENV=production. |
| O2 | Weights and thresholds | Provisional calibration; rate from the shadow bench report. |
| O3 | How is a "different arrangement" request detected? | `arrangeVariant` field, default false; detection is an owner decision. |
| O4 | May a candidate improve the floor overall while breaking one previously ok edge? | Allowed, and traced. |
| O5 | Nothing acceptable: what then? | Keep the baseline on a head-level tie. |
| O6 | Graph options | DEFAULT_GRAPH_OPTIONS (owner accepted the 7 differences). |
| O7 | Solver variants | Phase 4. |


## Verification handoff — 2026-12-02

Final English report completed in [RENODA_PHASE_3_IMPLEMENTATION_REPORT.md](RENODA_PHASE_3_IMPLEMENTATION_REPORT.md), including all 26 paired observations. CONDITIONAL GO for offline research only. The mandatory good baseline is preserved; a-owner remains an adverse ranking example. The archived engine stress failure passed five isolated full-file runs and three stress-only runs. The rug fixture fails before measurement in Phases 1–3. Report sections 15–17 identify behavior decisions for the owner. Implementation and thresholds are untouched in this verification; no commit, push, paid call or Phase 4 work.
