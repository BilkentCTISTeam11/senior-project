import { api, isApiError } from '../../api/client';
import { parseDecisions, parseProposal, type MatchDecisions, type MatchDecisionEntry, type MatchProposal, type MatchResponse, type MatchState } from './matchTypes';

/**
 * M9-4 P1c: the web build flag (default off). The server flag (`ROOM_MATCH_ENABLED`) decides the rest: a 404 `MATCH_DISABLED` makes the
 * match UI inert for the session. Deploy order: this build with the flag on, then the server flag.
 */
export const matchWebEnabled = (flag: unknown = import.meta.env.VITE_ROOM_MATCH): boolean => flag === '1';

export interface MatchSnapshot {
  stale: boolean;
  status: 'NONE' | 'QUEUED' | 'RUNNING' | 'READY' | 'PARTIAL' | 'FAILED';
  runId: string | null;
  /** The run's error code (a FAILED run: `DEADLINE`, ...); absent otherwise. */
  errorCode?: string | null;
  proposal: MatchProposal | null;
  designs: MatchDecisions;
}

/** `GET /rooms/:id/match` read defensively. Throws the ApiError (404 `MATCH_DISABLED` among them). */
export async function fetchMatch(roomId: string): Promise<MatchSnapshot> {
  const body = await api<MatchResponse>(`/rooms/${roomId}/match`);
  const run = body.run;
  const status = !run ? 'NONE' : run.status === 'SUPERSEDED' ? 'NONE' : run.status;
  const proposal = run && (run.status === 'READY' || run.status === 'PARTIAL') ? parseProposal(run.proposal) : null;
  return { stale: body.stale === true, status, runId: run?.id ?? null, errorCode: run?.errorCode ?? null, proposal, designs: parseDecisions(body.designs) };
}

export const isMatchDisabled = (error: unknown): boolean => isApiError(error) && error.statusCode === 404 && error.code === 'MATCH_DISABLED';

export interface ClaimBody {
  designId: string;
  runId: string;
  designVersion: number;
  applyId: string;
}

export const claimMatchApply = (roomId: string, body: ClaimBody) =>
  api<{ claimed: true; runId: string; applyId: string }>(`/rooms/${roomId}/match/apply`, { method: 'POST', body });

export interface DecisionPatch {
  capturedId: string;
  state: MatchState;
  productId?: string;
  answer?: string;
}

export async function patchMatchDecisions(roomId: string, body: { designId: string; runId: string; entries: DecisionPatch[] }): Promise<MatchDecisions[string]> {
  const out = await api<unknown>(`/rooms/${roomId}/match/decisions`, { method: 'PATCH', body });
  return parseDecisions({ d: out }).d!;
}

export type { MatchDecisionEntry };
