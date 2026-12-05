# S3.1 progress (resume file)

Spec: owner's "Renoda S3.1 — Intent Integrity and Verification Foundation" (2026-12-05). Base `8bc71e0cf`. Inputs: RENODA_S2_4_REPORT.md,
docs/evals/live-plan-2026-12-05/{preflight.md, runs-full.jsonl}, s24-preflight probes.
Rules: NO paid calls (ANTHROPIC_API_KEY blank in every test env; never run *.live.ts), no production activation, no push, no S3.2, focused
tests + tsc only, logs in /tmp/renoda-s3-1/. Do not edit `apps/api/test/live/renoda-plan-cases.ts`, `docs/evals/live-plan-2026-12-05/**`,
`docs/evals/live-semantic-*`. Final chat reply ≤3 lines; everything else goes to RENODA_S3_1_REPORT.md.
Commit trailer `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`. Never commit `apps/mobile/modules/capabilities/android/.gradle/` or
`RENODA_S2_2_VERIFICATION_REPORT.md`.

## Status
- [x] Orientation + interface freeze (Opus added `PlanProposalSchema.source`)
- [x] Round 1: WA (intent contract) || WB (approval + integration integrity)
- [x] Opus seam wiring (source lookup / failures in proposePlan if not done), preflight DEFECT probe flips, replay spec
- [x] Independent review + fixes, focused tests + tsc, report, commit

## Ownership
- **WA (intent contract):** `apps/api/src/ai/chat/design-tools.ts` (+spec), `chat.prompt.ts` (if needed), `propose/plan-proposal.ts` (+spec),
  `propose/action-plan.ts`, `propose/plan-executor.ts` (+spec), `propose/authoritative-intent.ts`, `propose/semantic-contract.ts` (+spec),
  `propose/targeted-move.ts`, `propose/propose.types.ts`, NEW `propose/prior-pose.ts`, NEW `propose/quantity-attribution.ts`,
  NEW `propose/plan-failures.ts` (+specs), `packages/*` scene/intent schema files only if a destination kind must be added there,
  bench `apps/api/test/placement-bench/renoda-bench/{plan-*.spec.ts, plan-cases.ts}` + NEW `s31-intent.spec.ts`, NEW `s31-replay.spec.ts`.
- **WB (integrity):** `propose/propose.service.ts` (+spec), `propose/propose.dto.ts` (+spec), `propose/propose.controller.ts` (+spec),
  `apps/api/src/ai/chat/chat.service.ts` (+spec; turn id plumbing only), web `apps/web/src/editor/ai/{ai.store.ts, ai.api.ts, mergeProposal.ts}`
  (+tests), web plan-card component only if a report field must be shown, NEW `apps/api/test/placement-bench/renoda-bench/s31-integrity.spec.ts`.
- Shared seam: `ChatTurn` in design-tools.ts (WA) gains `source?: { conversationId; messageId }`; WB passes it from chat.service; WA copies it
  into `planProposal.source`. `s24-preflight.spec.ts` DEFECT probes: WB flips 2a/2b/2c/2f/4b/5; WA flips 6. Rename `DEFECT:` → `FIXED (S3.1):`,
  assert the fixed behaviour, never delete.

## Frozen interface
- `PlanProposalSchema.source?: { conversationId: uuid; messageId: uuid }` (done). Plan path in propose.service: source REQUIRED; the server
  loads the user message (role user, conversation owned by caller, not deleted) and uses ITS text (same slice as ctx.userRequest) as the
  authoritative userRequest; client `userRequest` must equal it, else 400 `USER_REQUEST_MISMATCH`; missing/unknown source ⇒ 400
  `USER_REQUEST_UNBOUND`. No fallback to client text.
- PlanReport gains OPTIONAL additive fields (web schema must accept them; old receipts lack them):
  - `residual?: { text: string; status: 'unsupported' | 'deferred' }[]` (never satisfied).
  - per action `attribution?: { quantity: 'source_verified' | 'model_attributed' | 'none'; direction: same }`.
  - `failures?: { category: FailureCategory; code: string; actionId?: string; requirementId?: string; detail?: string }[]`, with
    `FailureCategory = 'missing_requirement' | 'wrong_target' | 'wrong_reference' | 'quantity_mismatch' | 'direction_mismatch' | 'unsupported' |
    'contradiction' | 'physical_infeasibility' | 'search_exhaustion' | 'integration_conflict' | 'revision_conflict'`.
- A plan with residual or model-attributed quantities: `outcome:'partial'`, `applicable:false`, `requiresApproval:true` (existing partial UX).
- New refusal codes: `COMPOSITION_MEMBER_UNSUPPORTED` (tool + buildServerPlan + post-check `EDITOR_MERGE_UNSUPPORTED`), `EXCHANGE_*` for swap.
- Accept (WB): body `{ requestKey, approvedPartial?: boolean, savedVersion: number }`; client counts ignored (field may still be accepted for
  compatibility but never stored). Plan receipts: strict (eligible outcome, explicit approval for partial, `design.version === savedVersion`,
  saved scene digest === receipt `plan.sceneDigest` after the same normalisation). S1 receipts: refuse ineligible statuses; counts = receipt
  aiItemIds present in saved scene with the proposed record. Existing event ⇒ idempotent ok before other checks. Rejections: 409 `ACCEPT_*`.
