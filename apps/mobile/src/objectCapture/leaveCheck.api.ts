import { captureAdviceListOf, type CaptureAdvice } from '@keyif/scene-schema';
import { useEffect, useState } from 'react';
import { client } from '../api/client';

/**
 * How long the phone waits for a leave check. The server's own worst case is a few seconds of lease retries plus a model
 * call of at most 30 s (OC-08 §3a); past this the phone gives up and shows nothing.
 */
export const LEAVE_CHECK_TIMEOUT_MS = 60_000;

/** One leave check per asset in an app session: each call is billed and a scan has 3 (OC-08d), kept for close-ups. */
const asked = new Map<string, Promise<CaptureAdvice[]>>();

/** Tests only: forget the answers of this app session. */
export function forgetLeaveChecks(): void { asked.clear(); }

async function ask(productId: string, assetId: string, timeoutMs: number): Promise<CaptureAdvice[]> {
  const controller = new AbortController();
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<CaptureAdvice[]>((resolve) => {
    timer = setTimeout(() => { controller.abort(); resolve([]); }, timeoutMs);
  });
  const read = (async (): Promise<CaptureAdvice[]> => {
    const { data, error } = await client.POST('/api/v1/vendor/products/{productId}/capture-leave-check', {
      params: { path: { productId } }, body: { assetId }, signal: controller.signal,
    });
    if (error || !data || typeof data !== 'object' || Array.isArray(data)) return [];
    const answer = data as { readable?: unknown; advice?: unknown };
    return answer.readable === true ? captureAdviceListOf(answer.advice) : [];
  })().catch(() => []);
  try { return await Promise.race([read, timeout]); }
  finally { clearTimeout(timer); }
}

/**
 * OC-06 06c-3 / OC-08d: the leave check of a scan whose reference photos the server has just stored (the evidence upload
 * answered 201). It never blocks and never throws: any error (4xx, 5xx, a network error, a timeout), an unreadable answer
 * or any other shape gives [], and so does an empty advice list. Codes this build does not know are left out
 * (`captureAdviceListOf`). Asked once per asset in an app session, whatever it answered.
 */
export function requestLeaveCheck(productId: string, assetId: string, timeoutMs = LEAVE_CHECK_TIMEOUT_MS): Promise<CaptureAdvice[]> {
  const known = asked.get(assetId);
  if (known) return known;
  const pending = ask(productId, assetId, timeoutMs);
  asked.set(assetId, pending);
  return pending;
}

/** The leave check's advice for the status screen: asked once `sent` is true (the 201 of the evidence upload), [] until then. */
export function useLeaveCheck(productId: string, assetId: string, sent: boolean): CaptureAdvice[] {
  const [advice, setAdvice] = useState<CaptureAdvice[]>([]);
  useEffect(() => {
    if (!sent) return;
    let active = true;
    void requestLeaveCheck(productId, assetId).then((list) => { if (active) setAdvice(list); });
    return () => { active = false; };
  }, [assetId, productId, sent]);
  return advice;
}
