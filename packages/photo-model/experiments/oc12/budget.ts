/**
 * OC-12 paid experiments (owner 2026-11-26: approved, 8–12 USD, run by the owner's assistant on the test machine): one
 * ledger for all of them, so no command can take the total over 12 USD. Before each paid call the caller reserves an upper
 * bound; the call is refused when the bound would pass the experiment's cap or the total cap. After the call the actual
 * cost replaces the bound. The ledger is a JSON file in the output folder (default `oc12-experiments-out/`, git-ignored).
 * It holds no key, no image and no personal data: experiment, USD, time, a short note.
 */
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname } from 'node:path';

export const OC12_TOTAL_CAP_USD = 12;
export const OC12_EXPERIMENT_CAP_USD = { D4b: 4, D2: 6, D5: 2 } as const;
export type Oc12Experiment = keyof typeof OC12_EXPERIMENT_CAP_USD;

export interface LedgerEntry { experiment: Oc12Experiment; usd: number; at: string; note: string }
export interface Ledger { entries: LedgerEntry[] }

export class BudgetError extends Error {
  constructor(message: string) { super(message); this.name = 'BudgetError'; }
}

export function readLedger(path: string): Ledger {
  if (!existsSync(path)) return { entries: [] };
  const value = JSON.parse(readFileSync(path, 'utf8')) as Ledger;
  if (!Array.isArray(value.entries) || !value.entries.every((e) => typeof e.usd === 'number' && e.usd >= 0 && e.experiment in OC12_EXPERIMENT_CAP_USD)) {
    throw new BudgetError(`The ledger ${path} is not readable; refusing to spend`);
  }
  return value;
}

export function writeLedger(path: string, ledger: Ledger): void {
  mkdirSync(dirname(path), { recursive: true });
  writeFileSync(path, `${JSON.stringify(ledger, null, 2)}\n`);
}

export function spentUsd(ledger: Ledger, experiment?: Oc12Experiment): number {
  return ledger.entries.filter((e) => !experiment || e.experiment === experiment).reduce((sum, e) => sum + e.usd, 0);
}

/** Throws `BudgetError` when `boundUsd` more would pass the experiment's cap or the 12 USD total; else the line to print. */
export function checkReserve(ledger: Ledger, experiment: Oc12Experiment, boundUsd: number): string {
  if (!(Number.isFinite(boundUsd) && boundUsd >= 0)) throw new BudgetError('The cost bound is not a number');
  const total = spentUsd(ledger);
  const mine = spentUsd(ledger, experiment);
  const cap = OC12_EXPERIMENT_CAP_USD[experiment];
  if (mine + boundUsd > cap) throw new BudgetError(`${experiment}: ${mine.toFixed(4)} spent + ${boundUsd.toFixed(4)} would pass its cap of ${cap} USD`);
  if (total + boundUsd > OC12_TOTAL_CAP_USD) throw new BudgetError(`total: ${total.toFixed(4)} spent + ${boundUsd.toFixed(4)} would pass ${OC12_TOTAL_CAP_USD} USD`);
  return `[budget] cumulative before this call: ${total.toFixed(4)} USD (${experiment}: ${mine.toFixed(4)} of ${cap}); this call at most ${boundUsd.toFixed(4)} USD`;
}

export function record(ledger: Ledger, experiment: Oc12Experiment, usd: number, note: string, now = new Date()): Ledger {
  return { entries: [...ledger.entries, { experiment, usd, at: now.toISOString(), note: note.slice(0, 200) }] };
}
