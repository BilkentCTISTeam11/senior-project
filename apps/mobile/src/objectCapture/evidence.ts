// OC-06 06c-2: the pure part of the evidence upload: how the server's answers are classed, and the upload state machine.

/** `sent`: stored. `retryNow`: one more try, then wait. `retryLater`: wait at once. `final`: these frames will never be accepted. */
export type EvidenceOutcome = 'sent' | 'retryNow' | 'retryLater' | 'final';

/**
 * The server's answers in three classes (spec "Upload state machine"). `status` 0 is a network error or a timeout; a 401
 * never reaches here as final (the upload refreshes once and then reports a network error).
 */
export function evidenceOutcome(status: number, code?: string): EvidenceOutcome {
  if (status >= 200 && status < 300) return 'sent';
  if (status === 503) return code === 'EVIDENCE_STORAGE_UNAVAILABLE' ? 'retryLater' : 'retryNow';
  // Every 400, 403, 404, 409 and 413 of the API is final: EVIDENCE_ASSET_APPROVED, EVIDENCE_ASSET_INVALID, EVIDENCE_EXPIRED,
  // OBJECT_CAPTURE_CONSENT_*, EVIDENCE_LIMIT, IMAGE_*, FRAMES_COUNT. 401, 408 and 429 are not. The API's errors carry a
  // JSON `code`; a 4xx without one came from something in between (a proxy, a captive portal) and decides nothing.
  if (code && status >= 400 && status < 500 && status !== 401 && status !== 408 && status !== 429) return 'final';
  return 'retryNow';
}

/** The receipt's states. `EVIDENCE_SENDING` is the spec's "the evidence upload" row: the model is accepted, the tries run. */
export type EvidenceState = 'MODEL_READY' | 'MODEL_UNCERTAIN' | 'EVIDENCE_SENDING' | 'EVIDENCE_PENDING' | 'DONE';
export type EvidenceEvent =
  /** The 202, or a recovered upload. `owner`: the signed-in user is the consenting user and still consents. */
  | { type: 'MODEL_ACCEPTED'; frames: number; owner: boolean }
  /** One upload try ended. `triesLeft`: another immediate try is allowed. */
  | { type: 'UPLOAD'; outcome: EvidenceOutcome; triesLeft: boolean }
  /** App foreground, status screen or scan screen. */
  | { type: 'RESUME' }
  /** Seven days after the first try. */
  | { type: 'EXPIRED' }
  /** The vendor discarded the capture, the user withdrew consent, or a different user is signed in. */
  | { type: 'REVOKED' };

/** Seven days after the first attempt, pending frames are deleted. */
export const EVIDENCE_PENDING_LIMIT_MS = 7 * 24 * 60 * 60_000;

export function nextEvidenceState(state: EvidenceState, event: EvidenceEvent): EvidenceState {
  if (state === 'DONE') return 'DONE';
  if (event.type === 'REVOKED' || event.type === 'EXPIRED') return 'DONE';
  switch (state) {
    case 'MODEL_READY':
    case 'MODEL_UNCERTAIN':
      if (event.type !== 'MODEL_ACCEPTED') return state;
      return event.frames > 0 && event.owner ? 'EVIDENCE_SENDING' : 'DONE';
    case 'EVIDENCE_SENDING':
    case 'EVIDENCE_PENDING':
      if (event.type === 'RESUME') return 'EVIDENCE_SENDING';
      if (event.type !== 'UPLOAD') return state;
      if (event.outcome === 'sent' || event.outcome === 'final') return 'DONE';
      return event.outcome === 'retryNow' && event.triesLeft ? 'EVIDENCE_SENDING' : 'EVIDENCE_PENDING';
  }
}
