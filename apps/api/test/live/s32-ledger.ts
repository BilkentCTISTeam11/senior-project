import { closeSync, existsSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync } from 'node:fs';
import { aiCostMicroUsd } from '../../src/ai/ai-pricing';

type Phase = 'planner' | 'verifier' | 'correction' | 'reverification';
type Ledger = {
  http: number; actualMicroUsd: number; unaccountedMicroUsd: number;
  entries: { phase: Phase; key: string; http: number; actualMicroUsd: number; reservedMicroUsd: number; ms: number }[];
};
const USD = 1_000_000;
const HTTP = 40;

/** Layered under the existing live-config and usage guards. Every outbound provider request consumes the same persistent allowance. */
export async function withS32Ledger<T>(path: string, key: string, phase: Phase, model: string, maxTokens: number,
  invoke: () => Promise<T>, actualSpent: () => number, caps: { http: number; usd: number } = { http: HTTP, usd: 1 }): Promise<T> {
  const lock = path + '.lock';
  const lockFd = openSync(lock, 'wx', 0o600);
  try {
    return await withLockedLedger(path, key, phase, model, maxTokens, invoke, actualSpent, caps);
  } finally {
    closeSync(lockFd);
    unlinkSync(lock);
  }
}

async function withLockedLedger<T>(path: string, key: string, phase: Phase, model: string, maxTokens: number,
  invoke: () => Promise<T>, actualSpent: () => number, caps: { http: number; usd: number }): Promise<T> {
  const ledger: Ledger = existsSync(path) ? JSON.parse(readFileSync(path, 'utf8')) : { http: 0, actualMicroUsd: 0, unaccountedMicroUsd: 0, entries: [] };
  if (!Number.isSafeInteger(ledger.http) || !Number.isSafeInteger(ledger.actualMicroUsd) || !Number.isSafeInteger(ledger.unaccountedMicroUsd)
      || Math.min(ledger.http, ledger.actualMicroUsd, ledger.unaccountedMicroUsd) < 0) throw new Error('S32 ledger invalid');
  const save = () => { writeFileSync(path + '.next', JSON.stringify(ledger, null, 2), { mode: 0o600 }); renameSync(path + '.next', path); };
  const reserve = Number(aiCostMicroUsd(model, { inputTokens: 0, outputTokens: maxTokens, cacheReadTokens: 0, cacheWriteTokens: 80_000 }));
  const original = globalThis.fetch;
  let generationReserve = 0;
  let settle = false;
  const startHttp = ledger.http, started = performance.now();
  // The harness is sequential. Preserve a reservation on interruption and prohibit redirects to other hosts.
  globalThis.fetch = async (input, init) => {
    const url = new URL(typeof input === 'string' || input instanceof URL ? input : input.url);
    if (url.origin !== 'https://api.anthropic.com' || !['/v1/messages/count_tokens', '/v1/messages'].includes(url.pathname))
      throw new Error('S32 unexpected provider endpoint');
    const cost = url.pathname === '/v1/messages' ? reserve : 0;
    if (ledger.http >= caps.http || ledger.actualMicroUsd + ledger.unaccountedMicroUsd + cost > caps.usd * USD)
      throw new Error('S32 cumulative provider cap');
    ledger.http++;
    generationReserve += cost;
    ledger.unaccountedMicroUsd += cost;
    save();
    return original(input, { ...init, redirect: 'error' });
  };
  try {
    const result = await invoke();
    settle = true;
    return result;
  } finally {
    globalThis.fetch = original;
    const actual = actualSpent();
    if (generationReserve && actual > 0) {
      ledger.actualMicroUsd += actual;
      // An unknown request, or more than one generation, retains the conservative reserve.
      if (settle && generationReserve === reserve) ledger.unaccountedMicroUsd -= generationReserve;
    }
    ledger.entries.push({ key, phase, http: ledger.http - startHttp, actualMicroUsd: actual, reservedMicroUsd: generationReserve, ms: Math.round(performance.now() - started) });
    save();
  }
}
