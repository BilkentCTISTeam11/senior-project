import { mergeStageParams, type OverviewState } from './overviewStage';

/**
 * P3-7 S11d: the walk in the page address. `?walk=1` is the walk, `&at=<spaceId>` the room it starts (or teleports) to. Every other param
 * (`stage`, `level`, `room`, `boxes`, `exterior` ...) is kept; leaving deletes `walk` and `at` explicitly (spec Rev 2 item 7), and every stage
 * change made through a page's `goStage` goes through `leaveWalkParams` too, so no stage URL carries a stale `walk=1`.
 */
export interface WalkRequest {
  /** The room to start in; null = the home's entrance. */
  at: string | null;
}

export function walkFromParams(params: URLSearchParams): WalkRequest | null {
  return params.get('walk') === '1' ? { at: params.get('at') || null } : null;
}

export function leaveWalkParams(current: URLSearchParams): URLSearchParams {
  const next = new URLSearchParams(current);
  next.delete('walk');
  next.delete('at');
  return next;
}

/** The address for a walk change: a request enters / teleports (`walk=1`, `at`), `null` leaves, optionally onto a stage in the same step. */
export function walkChangeParams(current: URLSearchParams, request: WalkRequest | null, exitTo?: OverviewState): URLSearchParams {
  if (!request) return leaveWalkParams(exitTo ? mergeStageParams(current, exitTo) : current);
  const next = new URLSearchParams(current);
  next.set('walk', '1');
  if (request.at) next.set('at', request.at);
  else next.delete('at');
  return next;
}
