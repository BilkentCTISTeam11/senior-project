/**
 * S4.5 Phase B: the apply gate. While the Phase A adjudication is pending the dev routes are READ-ONLY: every alternative is
 * `applicable: false` and `approve` answers 409 ALT_APPLY_BLOCKED. This constant is the one place that switches it ('open' enables approve
 * and undo). Specs inject either value through `LAYOUT_ALTERNATIVES_APPLY_GATE`; nothing else reads module state.
 */
export type AlternativesApplyGate = 'open' | 'blocked';
export const ALTERNATIVES_APPLY_GATE: AlternativesApplyGate = 'blocked';
export const LAYOUT_ALTERNATIVES_APPLY_GATE = Symbol('LAYOUT_ALTERNATIVES_APPLY_GATE');

/** The dedicated solver pool of the alternatives routes (one worker, separate from the proposal pool, so it can never starve a normal propose). */
export const LAYOUT_ALTERNATIVES_RUNNER = Symbol('LAYOUT_ALTERNATIVES_RUNNER');
