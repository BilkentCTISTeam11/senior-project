/** M9-1e-A §3 — one front finish for the whole kitchen by colour vote, the worktop and the carcass that goes with it. */
import type { ConfigLineOption, ConfigLineOptions } from '@keyif/scene-schema';
import { nearestOption } from './colour';
import type { FinishNote, KitchenScanFinishes, KitchenScanOptions } from './types';

export interface ColourVote {
  boxId: string;
  hex: string;
  /** Box area: width x height. */
  weight: number;
}

export interface FinishChoice {
  finishes: KitchenScanFinishes;
  /** Front-bearing boxes whose own colour was too far from every finish. */
  lowConfidence: Set<string>;
  /** The countertop box that drove the worktop, or the one whose colour was too far. */
  worktopBoxId?: string;
  worktopFromScan: boolean;
}

const firstVisible = (options: readonly ConfigLineOption[], prefer?: string): string | undefined =>
  options.find((o) => o.id === prefer && !o.hidden)?.id ?? options.find((o) => !o.hidden)?.id;

const CARCASS_OF_FRONT: Readonly<Record<string, string>> = { 'anthracite-matt': 'anthracite', 'oak-light': 'oak-light' };

export function chooseFinishes(
  line: ConfigLineOptions,
  votes: readonly ColourVote[],
  countertop: { boxId: string; hex: string } | null,
  o: Pick<KitchenScanOptions, 'colourMaxDe'>,
): FinishChoice {
  const notes: FinishNote[] = [];
  const lowConfidence = new Set<string>();
  const weights = new Map<string, number>();
  for (const v of votes) {
    const match = nearestOption(v.hex, line.frontFinish);
    if (!match) continue;
    if (match.dE > o.colourMaxDe) {
      lowConfidence.add(v.boxId);
      continue;
    }
    weights.set(match.option.id, (weights.get(match.option.id) ?? 0) + v.weight);
  }
  let front: string | undefined = [...weights.entries()].sort((a, b) => b[1] - a[1] || (a[0] < b[0] ? -1 : 1))[0]?.[0];
  if (front === undefined) {
    front = firstVisible(line.frontFinish, 'white-matt') ?? 'white-matt';
    notes.push(votes.length ? 'COLOUR_LOW_CONFIDENCE' : 'COLOUR_DEFAULTED');
  }

  const carcass = firstVisible(line.carcass, CARCASS_OF_FRONT[front] ?? 'white') ?? 'white';
  const handle = firstVisible(line.handle, 'bar-steel') ?? 'bar-steel';
  notes.push('HANDLE_DEFAULT');

  let worktop: string | undefined;
  let worktopBoxId: string | undefined;
  let worktopFromScan = false;
  if (countertop) {
    const match = nearestOption(countertop.hex, line.worktop);
    worktopBoxId = countertop.boxId;
    if (match && match.dE <= o.colourMaxDe) {
      worktop = match.option.id;
      worktopFromScan = true;
    } else lowConfidence.add(countertop.boxId);
  }
  if (worktop === undefined) {
    worktop = firstVisible(line.worktop) ?? 'white-stone';
    notes.push('WORKTOP_DEFAULTED');
  }
  return { finishes: { frontFinish: front, carcass, handle, worktop, notes }, lowConfidence, ...(worktopBoxId ? { worktopBoxId } : {}), worktopFromScan };
}
