/**
 * S4.5 Phase B: the apply gate. 'blocked' makes the dev routes READ-ONLY (every alternative `applicable: false`, approve answers 409
 * ALT_APPLY_BLOCKED); 'open' enables approve and undo. This constant is the one place that switches it. Specs inject either value through
 * `LAYOUT_ALTERNATIVES_APPLY_GATE`; nothing else reads module state.
 *
 * Opened for the dev-only route (still behind AI_DESIGN_ALTERNATIVES_DEV, which production startup rejects) after the s4.5 policy was
 * evaluated against the frozen Phase A adjudication with UNSAFE-ACCEPT 0/198 (adjudication-eval/s45-policy-eval.test.ts); every remaining
 * policy/witness disagreement is fail-closed (rejected, never applicable). Approve still re-verifies the exact stored candidate under s4.5.
 */
export type AlternativesApplyGate = 'open' | 'blocked';
export const ALTERNATIVES_APPLY_GATE: AlternativesApplyGate = 'open';
export const LAYOUT_ALTERNATIVES_APPLY_GATE = Symbol('LAYOUT_ALTERNATIVES_APPLY_GATE');

/** The dedicated solver pool of the alternatives routes (one worker, separate from the proposal pool, so it can never starve a normal propose). */
export const LAYOUT_ALTERNATIVES_RUNNER = Symbol('LAYOUT_ALTERNATIVES_RUNNER');
