/**
 * OC-01 spike only — the money rules, kept free of the network so they can be tested without spending
 * (`spend.live.ts`). Two limits hold at once: the ledger's total over every run in the data directory, and the
 * guard's total for this invocation. Both are checked BEFORE a call is sent, with the call's worst case added.
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync } from 'node:fs';
import { dirname } from 'node:path';

export interface LedgerEntry {
  at: string;
  run: string;
  product: string;
  /** The builder model whose cell this call belongs to, or `anchors`. */
  cell: string;
  model: string;
  servedBy: string | null;
  role: string;
  round: number;
  stop: string | null;
  refusal: string | null;
  inputTokens: number;
  outputTokens: number;
  thinkingTokens: number | null;
  cacheWriteTokens: number;
  cacheReadTokens: number;
  costMicroUsd: number;
  ms: number;
  /** A call that failed after it was sent is booked at its reserved worst case: it may have been billed. */
  failed?: string;
}

/** Reads `calls.jsonl`; a torn last line (a crash mid-write) is ignored. */
export function readLedger(file: string): LedgerEntry[] {
  if (!existsSync(file)) return [];
  const out: LedgerEntry[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line) as LedgerEntry); } catch { /* torn line */ }
  }
  return out;
}

export function appendLedger(file: string, entry: LedgerEntry): void {
  mkdirSync(dirname(file), { recursive: true });
  appendFileSync(file, `${JSON.stringify(entry)}\n`);
}

export const ledgerMicroUsd = (entries: readonly Pick<LedgerEntry, 'costMicroUsd'>[]): number =>
  entries.reduce((sum, entry) => sum + entry.costMicroUsd, 0);

/** What the guard has counted in this invocation (micro-USD); 0 when it has no spend file. */
export function invocationMicroUsd(file: string | undefined): number {
  if (!file || !existsSync(file)) return 0;
  const value = Number(readFileSync(file, 'utf8') || '0');
  return Number.isFinite(value) ? value : 0;
}

/** Pixels an image costs one token for, taken on the dear side (current models count about 784, older ones 750). */
const PIXELS_PER_TOKEN = 750;
/** The API shrinks a larger image to this before it counts it. */
const MAX_IMAGE_PIXELS = 3_750_000;
/** Headroom over the pixel count, as the fixed figures for photos and renders have it. */
const IMAGE_HEADROOM = 1.25;

/**
 * A generous count of the tokens of one image of a known size: its pixels (as far as the API keeps them) at the dear
 * rate, and a quarter on top. A composed look of 1024 x 512 comes to 874, the sheet of renders (1536 x 1024) to 2622,
 * where a photo is reserved at 2 400 whatever its size.
 */
export function estimateImageTokens(width: number, height: number): number {
  const pixels = Math.min(MAX_IMAGE_PIXELS, Math.max(0, width) * Math.max(0, height));
  if (!Number.isFinite(pixels)) return Math.ceil((MAX_IMAGE_PIXELS / PIXELS_PER_TOKEN) * IMAGE_HEADROOM);
  return Math.ceil((pixels / PIXELS_PER_TOKEN) * IMAGE_HEADROOM);
}

/**
 * A generous count of a prompt's tokens from what is in it: about three characters to a token (JSON is dense), a
 * prepared photo at its largest allowed size, a 640 px render, and every other image by its own pixels (`images`:
 * the composed looks and the sheet of renders, which are much smaller than a photo). Used only to reserve money
 * before a call.
 */
export function estimatePromptTokens(parts: { textChars: number; photos: number; renders: number; images?: readonly { width: number; height: number }[] }): number {
  const sized = (parts.images ?? []).reduce((sum, image) => sum + estimateImageTokens(image.width, image.height), 0);
  return Math.ceil(parts.textChars / 3) + parts.photos * 2_400 + parts.renders * 700 + sized + 500;
}

export class SpendStop extends Error {}

/** Why the next call may not be sent, or null when it may. */
export function spendRefusal(state: {
  ledgerMicroUsd: number;
  capMicroUsd: number;
  invocationMicroUsd: number;
  invocationCapMicroUsd: number;
  reserveMicroUsd: number;
}): string | null {
  const usd = (micro: number) => (micro / 1e6).toFixed(2);
  if (state.ledgerMicroUsd + state.reserveMicroUsd > state.capMicroUsd) {
    return `spike cap reached: ${usd(state.ledgerMicroUsd)} USD in the ledger, ${usd(state.reserveMicroUsd)} USD reserved for the next call, cap ${usd(state.capMicroUsd)} USD`;
  }
  if (state.invocationMicroUsd + state.reserveMicroUsd > state.invocationCapMicroUsd) {
    return `AI_LIVE_MAX_USD reached: ${usd(state.invocationMicroUsd)} USD in this run, ${usd(state.reserveMicroUsd)} USD reserved for the next call, limit ${usd(state.invocationCapMicroUsd)} USD`;
  }
  return null;
}

/** Tokens and cost of one cell of one run, from the ledger: the same after a resume as after one uninterrupted run. */
export function cellTotals(entries: readonly LedgerEntry[], run: string, product: string, cell: string) {
  const mine = entries.filter((entry) => entry.run === run && entry.product === product && entry.cell === cell);
  const sum = (pick: (entry: LedgerEntry) => number) => mine.reduce((n, entry) => n + pick(entry), 0);
  return {
    calls: mine.length,
    inputTokens: sum((e) => e.inputTokens + e.cacheWriteTokens + e.cacheReadTokens),
    outputTokens: sum((e) => e.outputTokens),
    thinkingTokens: sum((e) => e.thinkingTokens ?? 0),
    cacheReadTokens: sum((e) => e.cacheReadTokens),
    costUsd: sum((e) => e.costMicroUsd) / 1e6,
    seconds: Math.round(sum((e) => e.ms) / 1000),
  };
}
