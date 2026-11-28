/**
 * OC-12 paid experiments (owner 2026-11-26: approved, 8–12 USD, run by the owner's assistant on the test machine): one
 * ledger for all of them, so no command can take the total over 12 USD. Before each paid call the caller reserves an upper
 * bound; the call is refused when the bound would pass the experiment's cap or the total cap. After the call the actual
 * cost replaces the bound. The ledger is a JSON file in the output folder (default `oc12-experiments-out/`, git-ignored).
 * It holds no key, no image and no personal data: experiment, USD, time, a short note.
 */
import { closeSync, existsSync, mkdirSync, openSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

export const OC12_TOTAL_CAP_USD = 12;
/**
 * §22.5: D6, the face measurement (8 Haiku guide calls, about 0.002 USD), with its own cap inside the 12 USD total; §22.6
 * (Router expert): 0.01 USD, the same in the API's table (`product-capture-ai.ledger.ts`).
 */
export const OC12_EXPERIMENT_CAP_USD = { D4b: 4, D2: 6, D5: 2, D6: 0.01 } as const;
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

/**
 * Margin's conditions (2026-11-26): ONE ledger for every run, whatever `--out` says: `oc12-experiments-out/ledger.json` at
 * the repo root (or OC12_LEDGER for the dry tests). Outputs may go elsewhere; the spend never does.
 */
export function ledgerPath(env: NodeJS.ProcessEnv = process.env): string {
  return env.OC12_LEDGER ? resolve(env.OC12_LEDGER) : resolve(import.meta.dirname, '../../../../oc12-experiments-out/ledger.json');
}

/**
 * §22.6: a paid run that must use the test stack's ledger takes it from OC12_LEDGER only, under the API's rule
 * (`apps/api/src/config/env.schema.ts`): an absolute path ending in `/ledger.json`. It must already exist, so a paid run
 * can never start a second, empty ledger. Checked on the raw value (no `resolve`, which would make a relative path pass).
 */
export function requireLedgerFile(value: string | undefined): string {
  if (!value?.trim()) throw new BudgetError('OC12_LEDGER is not set: a paid run needs the ONE ledger (the test stack\'s absolute path ending in /ledger.json); nothing was sent');
  if (!(value.startsWith('/') && value.endsWith('/ledger.json'))) throw new BudgetError(`OC12_LEDGER must be an absolute path ending in /ledger.json (got ${value}); nothing was sent`);
  if (!existsSync(value)) throw new BudgetError(`OC12_LEDGER ${value} does not exist; a paid run never starts a second ledger; nothing was sent`);
  return value;
}

/** Runs one after another: a lock file beside the ledger, taken exclusively; a second run is refused, not queued. */
export function withLedgerLock<T>(path: string, run: () => Promise<T>): Promise<T> {
  mkdirSync(dirname(path), { recursive: true });
  const lock = join(dirname(path), 'ledger.lock');
  let fd: number;
  try { fd = openSync(lock, 'wx'); } catch { throw new BudgetError(`Another OC-12 run holds ${lock}; runs go one after another (remove the file only if no run is going)`); }
  closeSync(fd);
  return run().finally(() => rmSync(lock, { force: true }));
}

/**
 * Before a paid call: the bound is written as spent (so a crash between the call and its record cannot hide it).
 * After it: `settle` puts the actual cost in place of the bound. Returns the entry's index.
 */
export function reserve(path: string, experiment: Oc12Experiment, boundUsd: number, note: string): { line: string; index: number } {
  const ledger = readLedger(path);
  const line = checkReserve(ledger, experiment, boundUsd);
  const next = record(ledger, experiment, boundUsd, `${note} (bound, unsettled)`);
  writeLedger(path, next);
  return { line, index: next.entries.length - 1 };
}

export function settle(path: string, index: number, usd: number, note: string): void {
  const ledger = readLedger(path);
  const entry = ledger.entries[index];
  if (!entry || !(Number.isFinite(usd) && usd >= 0)) throw new BudgetError('Cannot settle the ledger entry');
  ledger.entries[index] = { ...entry, usd, note: note.slice(0, 200) };
  writeLedger(path, ledger);
}
