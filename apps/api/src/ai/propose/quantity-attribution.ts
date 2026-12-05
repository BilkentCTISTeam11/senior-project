import { QUANTITY_TOLERANCE_M, quantityCounts, type ClauseView } from './semantic-contract';

/*
 * S3.1: which number / direction belongs to which action. The server cannot read language, so it never guesses a pairing: a pairing is
 * `source_verified` only when it cannot be wrong, whatever the model did, and `model_attributed` otherwise (the user must approve it).
 * NO order, proximity or noun heuristics.
 *
 *  quantity:  'none' = the action states no distance.
 *             'source_verified' = every number the action uses is one the user stated AND the pairing is unambiguous: the request states
 *             exactly ONE distinct quantity (every quantity-bearing action uses it), or EVERY quantity-bearing action carries the same value(s).
 *             'model_attributed' = anything else (two different numbers in the request spread over several actions, or a number the request
 *             does not state at all).
 *  direction: the same over the displacement directions (north, left, toward ...): verified when there is one displacement action or all
 *             displacement actions share the same direction(s). NOTE: `source_verified` means the ACTION BINDING cannot be wrong; the
 *             direction WORD itself is the model's reading of the request (left vs north is not compared with the user's words).
 *
 * A model-attributed entry makes the whole plan at best 'partial' with required approval (the user sees each distance and direction on the card).
 */
export type AttributionStatus = 'source_verified' | 'model_attributed' | 'none';
export interface ActionAttribution { quantity: AttributionStatus; direction: AttributionStatus }
export interface AttributionResult { byAction: ReadonlyMap<string, ActionAttribution>; modelAttributed: boolean; /** A stated number no action carries (exchange-only plans). */ statedButUnused?: boolean }

const quantityKey = (metres: readonly number[]) => [...metres].map((m) => Math.round(m / QUANTITY_TOLERANCE_M)).sort((a, b) => a - b).join(',');
const hasDistance = (c: ClauseView): c is ClauseView & { distanceM: number } => (c.kind === 'displacement' || c.kind === 'distance') && typeof c.distanceM === 'number';

/** `clauses` of an action = its ledger clauses WITHOUT exchange clauses (they carry no stated number or direction). */
export function attributeActions(userRequest: string, actions: readonly { id: string; clauses: readonly (ClauseView & { direction?: string | undefined })[] }[], modelAssessed = false): AttributionResult {
  const stated = quantityCounts(userRequest);
  const metres = new Map(actions.map((a) => [a.id, a.clauses.filter(hasDistance).map((c) => c.distanceM)]));
  const directions = new Map(actions.map((a) => [a.id, [...new Set(a.clauses.flatMap((c) => (c.kind === 'displacement' && c.direction ? [c.direction] : [])))].sort()]));

  const bearing = actions.filter((a) => (metres.get(a.id) ?? []).length > 0);
  const sameValues = new Set(bearing.map((a) => quantityKey(metres.get(a.id)!))).size <= 1;
  const everyStated = bearing.every((a) => metres.get(a.id)!.every((m) => stated.some((q) => Math.abs(q.metres - m) <= QUANTITY_TOLERANCE_M)));
  // Multiset (review fix): a stated number used by more actions than it was stated is ambiguous ("both 30 cm" stated once, used twice; or the
  // model copied the only number onto a second action): model_attributed, the user approves it.
  const uses = bearing.flatMap((a) => metres.get(a.id)!);
  const withinStated = stated.every((q) => uses.filter((m) => Math.abs(q.metres - m) <= QUANTITY_TOLERANCE_M).length <= q.stated);
  const quantityVerified = everyStated && withinStated && (stated.length === 1 || sameValues);
  // A number the user stated that no action carries (only reachable for exchange-only plans, which skip the quantity veto) is never silently
  // dropped: the plan needs approval.
  const statedButUnused = stated.length > 0 && bearing.length === 0;

  const moving = actions.filter((a) => (directions.get(a.id) ?? []).length > 0);
  const directionVerified = new Set(moving.map((a) => directions.get(a.id)!.join(','))).size <= 1;

  const byAction = new Map<string, ActionAttribution>();
  for (const action of actions) {
    byAction.set(action.id, {
      quantity: (metres.get(action.id) ?? []).length ? (quantityVerified && !modelAssessed ? 'source_verified' : 'model_attributed') : 'none',
      direction: (directions.get(action.id) ?? []).length ? (directionVerified && !modelAssessed ? 'source_verified' : 'model_attributed') : 'none',
    });
  }
  const modelAttributed = statedButUnused || [...byAction.values()].some((a) => a.quantity === 'model_attributed' || a.direction === 'model_attributed');
  return { byAction, modelAttributed, ...(statedButUnused ? { statedButUnused } : {}) };
}
