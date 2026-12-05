# S3.3 progress (resume file)

Spec: owner's "Renoda S3.3 — Intelligent Recovery and Bounded Replanning" (2026-12-05). Base HEAD `d5d7f9e23` (report of verified checkpoint
`e2ec7b244`). Inputs: RENODA_S3_2_REPORT.md, /tmp/renoda-s3-2/ (evidence), frozen copy of the S3.2 first attempts:
`apps/api/test/placement-bench/renoda-bench/s33-recorded-first-attempts.json` (sha256 a9fa0e63…ef76, do not edit).
Rules: NO paid calls (ANTHROPIC_API_KEY blank; never run *.live.ts in live phases), no production activation, no push, no S3.4 implementation,
focused tests + tsc only, logs in /tmp/renoda-s3-3/. Frozen: `apps/api/test/live/renoda-plan-cases.ts` (sha a0fe3654…), `renoda-s32-cases.ts`,
`docs/evals/**`. Final chat reply ≤3 lines. Trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never commit
`apps/mobile/modules/capabilities/android/.gradle/` or `RENODA_S2_2_VERIFICATION_REPORT.md`.

## Status
- [x] Orientation; flags `AI_TOOL_RECOVERY`, `AI_PLAN_REPLAN` (off|on, default off, forbidden in production) added to env.schema.ts by Opus
- [x] Round 1: WA || WB done; Opus: web approval of satisfied+requiresApproval (useChatPlacement, ai.store), s24 probe updated (pre-existing S3.2 failure)
- [x] Round 2: WC scripted-provider browser e2e || WD S3.4 held-out evaluation preparation (no execution)
- [x] Independent review + fixes, focused tests + tsc, report, commit

## Ownership (round 1)
- **WA:** `apps/api/src/ai/chat/{design-tools.ts, semantic-correction.ts, semantic-chat.ts, chat.service.ts, router.ts (ledger accounting only)}` (+specs),
  NEW `chat/recovery-turn.ts` (+spec), `apps/api/src/ai/propose/semantic-contract.ts` (+spec; quantity lexicon only), bench NEW
  `renoda-bench/s33-recovery.spec.ts`, `renoda-bench/s33-replay.spec.ts`.
- **WB:** `apps/api/src/ai/propose/{plan-executor.ts, plan-proposal.ts, propose.service.ts, plan-card-integrity.ts, plan-failures.ts}` (+specs),
  NEW `propose/plan-replan.ts` (+spec), bench NEW `renoda-bench/s33-replan.spec.ts`.

## Frozen interface
- Recovery categories (WA, `recovery-turn.ts`): `tool_contract | semantic | ambiguous | search_exhaustion | physical_infeasibility | unsupported |
  security_revision`. One correction attempt per user turn shared by tool-contract repair and semantic correction. Geometric replanning happens
  inside the executor (WB) and is never a chat retry.
- WB: `PlanExecution.trace.replan?: { attempted: boolean; phases: number; evaluations: number; improved: boolean }`; `PlanReport.replanned?: true`
  when the returned scene came from the replan phase. With `AI_PLAN_REPLAN=on`, a replanned result is `applicable:false, requiresApproval:true`.
  A card with a parent attempt (corrected/repaired card) under `AI_TOOL_RECOVERY=on` or `AI_SEMANTIC_CORRECTION=on` is approval-gated by the
  service (`requiresApproval:true, applicable:false`), plus `PlanReport.corrected?: true`.
- New failure codes (plan-failures.ts, WB): `REPLAN_EXHAUSTED` → search_exhaustion; tool-contract codes WA needs mapped are sent to WB/Opus.
