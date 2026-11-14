import { useSession } from '../auth/session';
import { API_URL } from '../config';
import { currentObjectCaptureGrant, loadConsentMe, sameGrant } from './consent';
import { evidenceOutcome, EVIDENCE_PENDING_LIMIT_MS, nextEvidenceState, type EvidenceState } from './evidence';
import {
  discardObjectCapture, listObjectCapturesBrief, removeObjectCaptureEvidence, trimObjectCaptureToEvidence,
  type EvidenceFrame, type StoredObjectCapture,
} from './objectCapture';
import { discardSavedCapture, readUploadReceipt, rememberUpload, sweepUploadKeys } from './uploadReceipts';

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
  const principal = useSession.getState().principal;
  // Signed out: the frames wait for their user (or for the seven days).
  if (useSession.getState().status !== 'authenticated' || !principal) return;
  const receipt = await readUploadReceipt(capture.captureId);
  const frames = capture.evidence ?? [];
  if (!receipt) {
    // The model is not sent yet. Frames of another user, or frames nobody is on record for, go now, whichever screen
    // the signed-in user opens; a folder that holds nothing else goes whole.
    const foreign = (capture.evidenceCount ?? frames.length) > 0 && capture.meta.evidenceUserId !== principal.id;
    // Without a receipt nothing says which model frames belong to: a folder with no model and no images is of no use.
    if (!capture.hasModel && capture.imageCount === 0) await discardObjectCapture(capture.captureId);
    else if (foreign) await removeObjectCaptureEvidence(capture.captureId);
    return;
  }
  if (!receipt.evidence) return;
  const { assetId, productId, evidence } = receipt;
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
  // A server older than this app says nothing about the consent: that is "wait", not "withdrawn".
  if (!me.objectCaptureConsent) return;
  // Withdrawn since the frames were selected (also: withdrawn and given again): they are deleted, never sent.
  if (!sameGrant(currentObjectCaptureGrant(me)?.grantedAt, evidence.grantedAt)) { await done('failed'); return; }
  // Evidence storage is off on the server: every upload would answer 503. Wait.
  if (!me.objectCaptureConsent.enabled) return;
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
  try { captures = await listObjectCapturesBrief(); } catch { return; }
  // Listing has pruned what is too old; the keys of captures that are gone go with them.
  await sweepUploadKeys(captures.map((capture) => capture.captureId)).catch(() => {});
  for (const capture of captures) {
    inFlight = capture.captureId;
    await settle(capture).catch(() => {});
  }
  inFlight = null;
}

let running: Promise<void> | null = null;
let queued = false;
/**
 * Sends every waiting frame set, one flush at a time. A call during a flush makes it run once more, so a receipt written
 * meanwhile is not missed. Never rejects.
 */
/** How long a screen waits for a running flush before it goes on. Nothing a vendor does depends on the evidence upload. */
export const EVIDENCE_IDLE_WAIT_MS = 2_000;
/**
 * Resolves `true` when no flush is running, at once or within `EVIDENCE_IDLE_WAIT_MS`; `false` when one still runs after
 * that (a slow upload). The caller then goes on beside it: see `evidenceInFlight`.
 */
export function evidenceIdle(): Promise<boolean> {
  if (!running) return Promise.resolve(true);
  let timer: ReturnType<typeof setTimeout> | undefined;
  return Promise.race([
    running.then(() => true),
    new Promise<boolean>((resolve) => { timer = setTimeout(() => resolve(false), EVIDENCE_IDLE_WAIT_MS); }),
  ]).finally(() => clearTimeout(timer));
}
let inFlight: string | null = null;
/** The capture the running flush is working on (its frames may be on their way), or null. */
export function evidenceInFlight(): string | null { return running ? inFlight : null; }

export function flushEvidence(): Promise<void> {
  if (running) { queued = true; return running; }
  running = (async () => {
    do { queued = false; await run().catch(() => {}); } while (queued);
  })().finally(() => { running = null; });
  return running;
}

/**
 * Withdrawal (06b): every frame on this phone that was recorded for `userId`, and every frame nobody is on record for,
 * goes. A capture whose model is already sent goes whole; one that still holds its model or images loses only its frames.
 * Rejects when something could not be listed or deleted, so the caller does not report a finished withdrawal; a phone
 * without Object Capture holds no frames and resolves.
 */
export async function purgeLocalEvidence(userId: string): Promise<void> {
  // At most two seconds for a running flush. After that the purge goes on beside it: a set that is on its way arrives
  // after the server's withdrawal and is refused there, and the flush then finds its capture already gone.
  await evidenceIdle();
  let captures: StoredObjectCapture[];
  try { captures = await listObjectCapturesBrief(); }
  catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'UNSUPPORTED') return;
    throw error;
  }
  let failed: unknown;
  for (const capture of captures) {
    try {
      const receipt = await readUploadReceipt(capture.captureId);
      const owner = receipt?.evidence?.userId ?? capture.meta.evidenceUserId;
      const held = !!receipt?.evidence || (capture.evidenceCount ?? 0) > 0 || !!capture.meta.evidenceUserId;
      if (!held || (owner !== undefined && owner !== userId)) continue;
      if (receipt) await discardSavedCapture(capture.captureId, { assetId: receipt.assetId, productId: receipt.productId });
      else await removeObjectCaptureEvidence(capture.captureId);
    } catch (error) { failed = error ?? new Error('purge failed'); }
  }
  if (failed) throw failed;
}
