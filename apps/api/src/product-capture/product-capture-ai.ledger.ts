import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, rm, writeFile } from 'node:fs/promises';
import { dirname, join, resolve } from 'node:path';

/**
 * OC-12 §20.3: the capture AI route's side of the ONE experiment ledger. Same file and format as
 * `packages/photo-model/experiments/oc12/budget.ts` (`{ entries: [{ experiment, usd, at, note }] }`, the same caps); that
 * script is not part of the package build, so the few rules are kept here and a spec reads this file back with the
 * script's own reader.
 *
 * - Before a call its upper bound is written as spent (experiment D4b), so a crash between the call and its settle cannot
 *   hide it; it is refused when D4b's cap or the 12 USD total (every experiment's entries) would pass.
 * - After the call the actual cost replaces the bound. On a timeout or an unknown outcome the bound stays.
 * - `ledger.lock` beside the file is taken exclusively only around each read-modify-write (never across the model call),
 *   with short retries; a lock this process did not create is never removed. The experiment scripts hold it for a whole
 *   run, so a call made meanwhile is refused (the phone then uses its own rules).
 * - A note holds a random call token and the call's kind and outcome; never a user id, a hint, an image or an answer.
 */
export const OC12_TOTAL_CAP_USD = 12;
/**
 * §22.5: D6 (the face measurement) shares the ledger; the route reads its entries and counts them in the total. §22.6: its
 * cap is 0.01 USD, the same as budget.ts (a table without D6 would refuse the whole ledger once a D6 row exists).
 */
export const OC12_EXPERIMENT_CAP_USD = { D4b: 4, D2: 6, D5: 2, D6: 0.01 } as const;
export type Oc12Experiment = keyof typeof OC12_EXPERIMENT_CAP_USD;
export const CAPTURE_AI_EXPERIMENT: Oc12Experiment = 'D4b';
export const LEDGER_LOCK_FILE = 'ledger.lock';
export const LEDGER_LOCK_TRIES = 20;
export const LEDGER_LOCK_WAIT_MS = 25;

export interface LedgerEntry { experiment: Oc12Experiment; usd: number; at: string; note: string }
export interface Ledger { entries: LedgerEntry[] }

export class LedgerError extends Error {
  constructor(readonly reason: 'cap' | 'unreadable' | 'busy' | 'missing', message: string) {
    super(message);
    this.name = 'LedgerError';
  }
}

const sleep = (ms: number) => new Promise((done) => setTimeout(done, ms));
const isExperiment = (value: unknown): value is Oc12Experiment => typeof value === 'string' && Object.hasOwn(OC12_EXPERIMENT_CAP_USD, value);

export function spentUsd(ledger: Ledger, experiment?: Oc12Experiment): number {
  return ledger.entries.filter((entry) => !experiment || entry.experiment === experiment).reduce((sum, entry) => sum + entry.usd, 0);
}

export class CaptureAiLedger {
  readonly path: string;

  constructor(path: string, private readonly lock = { tries: LEDGER_LOCK_TRIES, waitMs: LEDGER_LOCK_WAIT_MS }) {
    this.path = resolve(path);
  }

  /** Writes the bound as spent and returns the entry's token (for `settle`); `LedgerError` when it would pass a cap. */
  async reserve(boundUsd: number, label: string, now = new Date()): Promise<string> {
    if (!(Number.isFinite(boundUsd) && boundUsd >= 0)) throw new LedgerError('cap', 'The cost bound is not a number');
    const token = `capture-ai-${randomUUID().slice(0, 8)}`;
    await this.locked(async () => {
      const ledger = await this.read();
      const mine = spentUsd(ledger, CAPTURE_AI_EXPERIMENT);
      const total = spentUsd(ledger);
      const cap = OC12_EXPERIMENT_CAP_USD[CAPTURE_AI_EXPERIMENT];
      if (mine + boundUsd > cap) throw new LedgerError('cap', `${CAPTURE_AI_EXPERIMENT} would pass its cap of ${cap} USD`);
      if (total + boundUsd > OC12_TOTAL_CAP_USD) throw new LedgerError('cap', `the total would pass ${OC12_TOTAL_CAP_USD} USD`);
      ledger.entries.push({ experiment: CAPTURE_AI_EXPERIMENT, usd: boundUsd, at: now.toISOString(), note: `${token} ${label} (bound, unsettled)`.slice(0, 200) });
      await this.write(ledger);
    });
    return token;
  }

  /** Puts `usd` in place of the token's bound. */
  async settle(token: string, usd: number, label: string): Promise<void> {
    if (!(Number.isFinite(usd) && usd >= 0)) throw new LedgerError('unreadable', 'Cannot settle with a cost that is not a number');
    await this.locked(async () => {
      const ledger = await this.read();
      const index = ledger.entries.findIndex((entry) => entry.note.startsWith(`${token} `));
      if (index < 0) throw new LedgerError('unreadable', 'The reserved entry is not in the ledger');
      ledger.entries[index] = { ...ledger.entries[index]!, usd, note: `${token} ${label}`.slice(0, 200) };
      await this.write(ledger);
    });
  }

  async read(): Promise<Ledger> {
    let text: string;
    try {
      text = await readFile(this.path, 'utf8');
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return { entries: [] };
      throw new LedgerError('unreadable', 'The ledger cannot be read; refusing to spend');
    }
    let value: unknown;
    try { value = JSON.parse(text); } catch { throw new LedgerError('unreadable', 'The ledger is not JSON; refusing to spend'); }
    const entries = (value as { entries?: unknown } | null)?.entries;
    if (!Array.isArray(entries) || !entries.every((entry: Partial<LedgerEntry>) =>
      typeof entry === 'object' && entry !== null && typeof entry.usd === 'number' && Number.isFinite(entry.usd) && entry.usd >= 0 && isExperiment(entry.experiment)
      && typeof entry.note === 'string' && typeof entry.at === 'string')) {
      throw new LedgerError('unreadable', 'The ledger is not readable; refusing to spend');
    }
    return { entries: entries as LedgerEntry[] };
  }

  private async write(ledger: Ledger): Promise<void> {
    const temp = `${this.path}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
    await writeFile(temp, `${JSON.stringify(ledger, null, 2)}\n`);
    await rename(temp, this.path);
  }

  private async locked<T>(run: () => Promise<T>): Promise<T> {
    const lock = join(dirname(this.path), LEDGER_LOCK_FILE);
    await mkdir(dirname(this.path), { recursive: true });
    let created = false;
    for (let attempt = 0; attempt < this.lock.tries && !created; attempt++) {
      try {
        await (await open(lock, 'wx')).close();
        created = true;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EEXIST') throw new LedgerError('unreadable', 'The ledger lock cannot be taken');
        await sleep(this.lock.waitMs);
      }
    }
    if (!created) throw new LedgerError('busy', 'Another OC-12 run holds the ledger');
    try {
      return await run();
    } finally {
      await rm(lock, { force: true });
    }
  }
}
