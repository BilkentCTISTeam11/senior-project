import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { PROPOSE_COST_CAP_MICRO_USD } from '../../../src/ai/propose/stage-runner';
import type { CellResult } from './cell-types';

/** The pipeline's hard per-proposal ceiling in USD (enforced by worst-case projection before every provider call; AI-17: 0.03). */
export const PER_CELL_RESERVE_USD = PROPOSE_COST_CAP_MICRO_USD / 1_000_000;

/** Reads `cells.jsonl`: one JSON object per line; a torn last line (crash mid-write) is ignored. */
export function readCells(file: string): CellResult[] {
  if (!existsSync(file)) return [];
  const out: CellResult[] = [];
  for (const line of readFileSync(file, 'utf8').split('\n')) {
    if (!line.trim()) continue;
    try { out.push(JSON.parse(line) as CellResult); } catch { /* torn line */ }
  }
  return out;
}

/** USD already spent by a runId: the sum of `costUsd` of every cell written so far (aborted ones included: they were billed). */
export const spentUsd = (cells: readonly Pick<CellResult, 'costUsd'>[]): number => cells.reduce((n, c) => n + c.costUsd, 0);

/**
 * The pre-cell rule: a cell starts only when `spent + PER_CELL_RESERVE_USD <= cap`, so the cap is never exceeded (up to projection error).
 * `AI_LIVE_MAX_USD` caps the runId, not the invocation.
 */
export const mayStartCell = (spent: number, cap: number): boolean => spent + PER_CELL_RESERVE_USD <= cap + 1e-9;

/** Seeds the guard's per-invocation spend file (micro-USD) with what the runId already spent, so a resume continues from it. */
export function seedSpendFile(file: string | undefined, cells: readonly Pick<CellResult, 'costUsd'>[]): number {
  const micro = Math.round(spentUsd(cells) * 1_000_000);
  if (file) writeFileSync(file, String(micro));
  return micro / 1_000_000;
}

/** The guard's spend-stop error (`recordLiveSpend`) or the client's budget refusal: the cell is aborted, never a failure. */
export function isSpendStop(error: unknown): boolean {
  if (error instanceof Error && /spend stop reached/.test(error.message)) return true;
  return (error as { code?: unknown } | null)?.code === 'AI_BUDGET_EXCEEDED';
}

/** Cells of this run that a resume must skip: every `cellKey` already in the log (excluded ones too: they were billed). */
export const doneKeys = (cells: readonly Pick<CellResult, 'cellKey'>[]): Set<string> => new Set(cells.map((c) => c.cellKey));
