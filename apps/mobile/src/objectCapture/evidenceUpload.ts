import { useSession } from '../auth/session';
import { API_URL } from '../config';
import { currentObjectCaptureGrant, loadConsentMe } from './consent';
import { evidenceOutcome, EVIDENCE_PENDING_LIMIT_MS, nextEvidenceState, type EvidenceState } from './evidence';
import {
  listObjectCaptures, removeObjectCaptureEvidence, trimObjectCaptureToEvidence,
  type EvidenceFrame, type StoredObjectCapture,
} from './objectCapture';
import { discardSavedCapture, readUploadReceipt, rememberUpload } from './uploadReceipts';

// OC-06 06c-2: the reference frames of a scan go to the evidence route after the model was accepted. The scan never
// depends on it: nothing here throws to a screen, and a failure only leaves the frames waiting (or deletes them).

/** Two tries when the model is accepted or the upload is resumed, about ten seconds apart. */
export const EVIDENCE_TRIES = 2;
export const EVIDENCE_RETRY_DELAY_MS = 10_000;
/** The route allows 10 uploads a minute and retries count: one capture is tried at most once in this time across flushes. */
export const EVIDENCE_MIN_INTERVAL_MS = 30_000;
const EVIDENCE_TIMEOUT_MS = 120_000;

export type EvidenceAnswer = { status: number; code?: string };

function send(token: string, input: { productId: string; assetId: string; frames: EvidenceFrame[] }): Promise<EvidenceAnswer> {
  return new Promise((resolve) => {
    const request = new XMLHttpRequest();
    let settled = false;
    const finish = (answer: EvidenceAnswer) => {
      if (settled) return;
      settled = true;
      request.onload = null; request.onerror = null; request.ontimeout = null; request.onabort = null;
      resolve(answer);
    };
    request.open('POST', `${API_URL.replace(/\/$/, '')}/vendor/products/${encodeURIComponent(input.productId)}/capture-evidence`);
    request.timeout = EVIDENCE_TIMEOUT_MS;
    request.withCredentials = false;
    request.setRequestHeader('Authorization', `Bearer ${token}`);
    // React Native supplies the boundary: no Content-Type by hand. Fields go before files (the server reads them in order).
    const body = new FormData();
    body.append('assetId', input.assetId);
    input.frames.forEach((frame, index) => {
      body.append('frames', { uri: frame.uri, name: `${String(index).padStart(2, '0')}.jpg`, type: 'image/jpeg' } as unknown as Blob);
    });
    request.onload = () => {
      let code: string | undefined;
      try {
        const parsed: unknown = JSON.parse(request.responseText);
        if (parsed && typeof parsed === 'object' && 'code' in parsed && typeof parsed.code === 'string') code = parsed.code;
      } catch { /* an error can be plain text */ }
      finish({ status: request.status, ...(code ? { code } : {}) });
    };
    request.onerror = () => finish({ status: 0 });
    request.ontimeout = () => finish({ status: 0 });
    request.onabort = () => finish({ status: 0 });
    request.send(body);
  });
}

/**
 * One upload of a frame set as `userId`. Status 0 is "no answer": a network error, a timeout, a session that is not that
 * user's, or a 401 that one refresh did not cure (the model upload's rule, then a network error).
 */
export async function postEvidence(input: { productId: string; assetId: string; frames: EvidenceFrame[]; userId: string }): Promise<EvidenceAnswer> {
  const active = () => {
    const session = useSession.getState();
    return session.status === 'authenticated' && session.principal?.id === input.userId;
  };
  let token: string | null;
  try { token = await useSession.getState().getValidAccessToken(); } catch { return { status: 0 }; }
  if (!token || !active()) return { status: 0 };
  let answer = await send(token, input);
  if (answer.status === 401) {
    try { token = await useSession.getState().refresh(); } catch { return { status: 0 }; }
    if (!token || !active()) return { status: 0 };
    answer = await send(token, input);
    if (answer.status === 401) return { status: 0 };
  }
  return answer;
}

/** What became of an asset's frames in this app session: `failed` means they could finally not be sent. */
export type EvidenceResult = 'sent' | 'pending' | 'failed';
const results = new Map<string, EvidenceResult>();
const lastTry = new Map<string, number>();
export function evidenceResult(assetId: string): EvidenceResult | null { return results.get(assetId) ?? null; }

const delay = (ms: number) => new Promise<void>((resolve) => { setTimeout(resolve, ms); });

async function settle(capture: StoredObjectCapture): Promise<void> {
  const receipt = await readUploadReceipt(capture.captureId);
  if (!receipt?.evidence) return;
  const { assetId, productId, evidence } = receipt;
  const principal = useSession.getState().principal;
  // Signed out: the frames wait for their user (or for the seven days).
  if (useSession.getState().status !== 'authenticated' || !principal) return;
  const frames = capture.evidence ?? [];
  const done = async (result: EvidenceResult) => {
    results.set(assetId, result);
    // The receipt loses its evidence part first, so a failed delete is finished by the scan screen as before.
    await discardSavedCapture(capture.captureId, { assetId, productId });
  };
  let state: EvidenceState = nextEvidenceState('EVIDENCE_PENDING', { type: 'RESUME' });
  if (principal.id !== evidence.userId || frames.length === 0) state = nextEvidenceState(state, { type: 'REVOKED' });
  else if (Date.now() - evidence.firstAt > EVIDENCE_PENDING_LIMIT_MS) state = nextEvidenceState(state, { type: 'EXPIRED' });
  if (state === 'DONE') { await done('failed'); return; }

  results.set(assetId, 'pending');
  let me: Awaited<ReturnType<typeof loadConsentMe>>;
  try { me = await loadConsentMe(); } catch { return; }
  if (useSession.getState().principal?.id !== evidence.userId) return;
  // Withdrawn since the frames were selected: they are deleted, never sent.
  if (currentObjectCaptureGrant(me) === null) { await done('failed'); return; }
  // Evidence storage is off on the server: every upload would answer 503. Wait.
  if (!me.objectCaptureConsent?.enabled) return;
  if (Date.now() - (lastTry.get(capture.captureId) ?? -Infinity) < EVIDENCE_MIN_INTERVAL_MS) return;

  let attempts = evidence.attempts;
  let tries = EVIDENCE_TRIES;
  while (state === 'EVIDENCE_SENDING') {
    tries -= 1; attempts += 1;
    lastTry.set(capture.captureId, Date.now());
    const answer = await postEvidence({ productId, assetId, frames, userId: evidence.userId });
    const outcome = evidenceOutcome(answer.status, answer.code);
    state = nextEvidenceState(state, { type: 'UPLOAD', outcome, triesLeft: tries > 0 });
    if (state === 'DONE') { await done(outcome === 'sent' ? 'sent' : 'failed'); return; }
    if (state === 'EVIDENCE_SENDING') await delay(EVIDENCE_RETRY_DELAY_MS);
  }
  // EVIDENCE_PENDING: keep only the frames and the receipt; the next foreground, status screen or scan screen tries again.
  await rememberUpload(capture.captureId, { assetId, productId, evidence: { ...evidence, attempts } });
  await trimObjectCaptureToEvidence(capture.captureId).catch(() => {});
}

async function run(): Promise<void> {
  if (useSession.getState().status !== 'authenticated') return;
  let captures: StoredObjectCapture[];
  // BUSY (a capture or a reconstruction runs) or no Object Capture on this phone: nothing to do now.
  try { captures = await listObjectCaptures(); } catch { return; }
  for (const capture of captures) await settle(capture).catch(() => {});
}

let running: Promise<void> | null = null;
let queued = false;
/**
 * Sends every waiting frame set, one flush at a time. A call during a flush makes it run once more, so a receipt written
 * meanwhile is not missed. Never rejects.
 */
export function flushEvidence(): Promise<void> {
  if (running) { queued = true; return running; }
  running = (async () => {
    do { queued = false; await run().catch(() => {}); } while (queued);
  })().finally(() => { running = null; });
  return running;
}

/**
 * Withdrawal (06b): every frame on this phone that was recorded for `userId` goes. A capture whose model is already sent
 * goes whole; one that still holds its model or images loses only its frames. Never rejects: what cannot be deleted now
 * (BUSY) is deleted by the next flush, which finds no consent.
 */
export async function purgeLocalEvidence(userId: string): Promise<void> {
  await running?.catch(() => {});
  let captures: StoredObjectCapture[];
  try { captures = await listObjectCaptures(); } catch { return; }
  for (const capture of captures) {
    try {
      const receipt = await readUploadReceipt(capture.captureId);
      if ((receipt?.evidence?.userId ?? capture.meta.evidenceUserId) !== userId) continue;
      if (receipt) await discardSavedCapture(capture.captureId, { assetId: receipt.assetId, productId: receipt.productId });
      else await removeObjectCaptureEvidence(capture.captureId);
    } catch { /* see above */ }
  }
}
