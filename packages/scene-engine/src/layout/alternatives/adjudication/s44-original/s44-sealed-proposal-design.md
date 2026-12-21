# Carrying an exact full-room alternative through the sealed plan-card path (design only)

Status: design, no code. Scene-engine pieces (`verifyCandidate`, `selectAlternatives`, `buildSuggestion`) exist; apps/api pieces below do not.

## What exists in apps/api (read from source)
- `ai/propose/action-plan.ts`: `ActionPlanSchema` = `{designId, baseVersion, actions[1..MOVE_ITEM_IDS_MAX]}` where an action is `move` (targetId + requirements), `unsupported` or `unresolved`. Poses are NOT carried: destinations are derived server-side from requirements. `validateActionPlan` returns a `PlanBinding` `{designId, baseVersion, sceneDigest, authorityDigest, digest}` (sha256 of canonical JSON). `sceneDigestOf(scene)` is sha256 over the whole baseline scene.
- `ai/propose/plan-executor.ts`: `executeActionPlan` refuses when `current` (designId, version, scene digest) differs from the binding, then re-solves and re-verifies each action (`reverifyLedger`).
- `ai/propose/plan-card-integrity.ts`: `startPlanCardAttempt` (turn identity check) -> `storePlanCard` (zod `.strict()` card in the assistant message) -> `issuedPlanCardOf` (single card per message, re-parsed at read). The card holds a `PlanProposal`; accept re-runs the executor.
- Consequence: a card describes intent (an action list) and is re-derived at accept time. An alternative layout from the selector is a materialized scene of ALL items; squeezing it into move actions would truncate it (cap `MOVE_ITEM_IDS_MAX`) and lose exactness.

## Proposed carrier: `MaterializedLayoutProposal`
A second, sibling proposal variant stored in the same sealed card slot (`PlanProposalSchema` becomes a discriminated union on `kind: 'action_plan' | 'materialized_layout'`; the card, attempt and `issuedPlanCardOf` identity logic is unchanged).

```
MaterializedLayoutProposal {
  kind: 'materialized_layout'
  designId, baseVersion            // as in ActionPlan
  sceneDigest                      // sceneDigestOf(base scene) - existing helper
  candidateId, poseHash            // graph/select candidateIdOf / poseHashOf
  poses: { itemId, position{x,y,z}, rotationY }[]   // EXACT absolute pose for EVERY item, sorted by id, no cap
  constraints: CandidateConstraints (source:'server'|'user') + constraintsHash
  verification: { verificationHash, checks[{id,outcome}] }   // from scene-engine verifyCandidate
  knowledgeVersions, profile? {ownerId, revision, hash}
  suggestionKind, explanation {en,tr}, requiresApproval: true
  digest = sha256(canonicalJson(all of the above))            // same canonicalJson as action-plan.ts
}
```
Why every item: the verifier's inventory check compares the full item set; a partial list cannot prove that unlisted items did not move. Items that do not move are still listed with their baseline pose, so "no change" is explicit and checkable. Only `id`, pose are in `poses`; all other item fields are taken from the base scene (the scene-engine inventory check already requires them unchanged).

## Lifecycle
1. Propose (server): build `CandidateConstraints` from the user's request and the live design (protected ids, regions, scope, mandatory, width, `baseRevision = String(design.version)`, `baselineFingerprint = poseHashOf(scene)`). Generate candidates, run `verifyCandidate` for each, `selectAlternatives` (max 3), `buildSuggestion`. Each alternative becomes one materialized proposal; the response card carries up to 3 (one sealed attempt each, `parentAttemptId` links as for corrections).
2. Seal: `startPlanCardAttempt` + `storePlanCard` as today (same turn identity checks), plus: the server recomputes `verificationHash` and `digest` before sealing and refuses to seal if they differ. The client never supplies poses, constraints or hashes that are trusted.
3. Accept (server, authoritative): load the current design; require `design.version === baseVersion` and `sceneDigestOf(current.scene) === sceneDigest` (stale revision -> refuse, offer re-propose). Rebuild constraints from the SEALED copy (not from the client), materialize the scene by applying `poses`, then re-run scene-engine `verifyCandidate` against the CURRENT design. Require `verified === true` AND `verificationHash === sealed.verification.verificationHash`. Only then write the scene through the normal design-save path as ONE revision, with an undo entry. Any mismatch -> no write, structured refusal (code per failed check id).
4. Approval is explicit: `requiresApproval: true` is part of the digest; no auto-accept path exists.

## What stays authoritative in apps/api (NOT exercised by scene-engine)
| Concern | Where | Not covered by `verifyCandidate` because |
|---|---|---|
| Design version / optimistic concurrency | design save (`DesignsService`) | scene has no revision field; `baseRevision` is an opaque caller string |
| Plan ledger, authority digest, requirement binding | `validateActionPlan`, `planBindingOf`, `reverifyLedger` | those bind ACTION plans; the materialized variant replaces them with `constraints` + `constraintsHash` |
| Card sealing and identity | `plan-card-integrity.ts` | scene-engine seals nothing |
| Final verification at accept | `AiProposeService` / executor | must call the scene-engine verifier again on the current design |
| Authz, ownership, quota, audit, persistence | API layer | out of scope |
| Constraint authorship | server | `validateConstraints` is structural only; it rejects preference-shaped fields but cannot prove who wrote the data |

## Open decisions for the owner
- Schema change to `PlanProposalSchema` (union) touches a frozen area; needs an explicit go before implementation.
- Size: 100+ items x pose is small (few KB) but the card is stored in message content; confirm the row-size budget.
- Whether three alternatives are three cards or one card with three attempts (identity rules prefer one card per attempt).
- Provisional thresholds (`POSE_TOLERANCE`, `ALTERNATIVE_THRESHOLDS`) are Renoda-provisional and need calibration on real pools.
