import type { LayoutInput, LayoutRequest, ProductDims } from '@keyif/scene-engine';
import type { CellResult } from './cell-types';
import type { LayoutCaptureFile } from './layout-capture';
import { runDir } from './out-dir';
import { readCells } from './spend';
import { join } from 'node:path';

/**
 * AI-07 E10e-c (spec 4.6.4.3): the same-rank substitution replay ($0). Two `MODE=candidates` runs on the cached briefs give, per
 * cell (`briefId|templateKey|repeat`) of a tight room, the candidates A3 offered to each compact-eligible floor-object slot with
 * compact-first A3 off ("today") and on. For each captured floor request of such a slot, the chosen product's rank in the "off"
 * list is found and the product at the same rank of the "on" list (the last one when the list is shorter) replaces it. This
 * emulates "Haiku picks the same position": it is neither an upper nor a lower bound. Dims come from the recorded candidates (the
 * eval DB, seeded from `catalogue.fixture.json`); the rest of the product's dims (anchors, support, recess) are its category's,
 * taken from the replaced product. Nothing is removed.
 */

export type Footprints = NonNullable<CellResult['candidateFootprints']>;
export interface CompactRuns { off: ReadonlyMap<string, Footprints>; on: ReadonlyMap<string, Footprints> }

export const cellPairKey = (c: { briefId: string; templateKey: string; repeat: number }): string => `${c.briefId}|${c.templateKey}|${c.repeat}`;

/** The candidate footprints of every cell of the given runs, by `briefId|templateKey|repeat` (cells without them are skipped). */
export function loadFootprints(runIds: readonly string[], env: NodeJS.ProcessEnv = process.env): Map<string, Footprints> {
  const out = new Map<string, Footprints>();
  for (const runId of runIds) {
    for (const cell of readCells(join(runDir(runId, env), 'cells.jsonl'))) if (cell.candidateFootprints) out.set(cellPairKey(cell), cell.candidateFootprints);
  }
  return out;
}

export interface CompactSubstitution {
  itemId: string; category: string; rank: number; from: string; to: string; fromM2: number; toM2: number; fromPrice: number; toPrice: number;
}

export interface CompactSim {
  /** The cell's room is tight in the "on" run. */
  tight: boolean;
  /** Captured floor requests of compact slots, and those whose chosen product was not in the "off" list (left as they are). */
  eligible: number; unranked: number;
  substitutions: CompactSubstitution[];
  /** Footprint sum (m²) of the eligible requests' products before and after. */
  beforeM2: number; afterM2: number;
  input: LayoutInput;
}

const area = (d: readonly number[]) => d[0]! * d[1]!;

export function simulateCompact(capture: LayoutCaptureFile, input: LayoutInput, runs: CompactRuns): CompactSim {
  const key = cellPairKey(capture);
  const off = runs.off.get(key), on = runs.on.get(key);
  const none: CompactSim = { tight: !!on?.tight, eligible: 0, unranked: 0, substitutions: [], beforeM2: 0, afterM2: 0, input };
  if (!off || !on || !on.tight || !on.applied) return none;
  const offBy = new Map(off.slots.map((s) => [s.slotId, s]));
  const onBy = new Map(on.slots.map((s) => [s.slotId, s]));
  const products = new Map(input.products);
  const substitutions: CompactSubstitution[] = [];
  let eligible = 0, unranked = 0, beforeM2 = 0, afterM2 = 0;
  const requests: LayoutRequest[] = input.requests.map((r) => {
    const slot = capture.proposal?.requestSlots[r.itemId];
    const a = slot && offBy.get(slot.slotId), b = slot && onBy.get(slot.slotId);
    if (!slot || !a || !b || b.offered.length === 0) return r;
    eligible++;
    const old = input.products.get(r.productId);
    const rank = a.offered.findIndex((c) => c.id === r.productId);
    const oldM2 = old ? old.width * old.depth : 0;
    beforeM2 += oldM2;
    if (rank < 0 || !old) { unranked++; afterM2 += oldM2; return r; }
    const pick = b.offered[Math.min(rank, b.offered.length - 1)]!;
    afterM2 += area(pick.dimsM);
    if (pick.id === r.productId) return r;
    if (!products.has(pick.id)) {
      const dims: ProductDims = { ...old, productId: pick.id, width: pick.dimsM[0], depth: pick.dimsM[1], height: pick.dimsM[2], heightMap: null };
      products.set(pick.id, dims);
    }
    substitutions.push({
      itemId: r.itemId, category: slot.category, rank, from: r.productId, to: pick.id, fromM2: oldM2, toM2: area(pick.dimsM),
      fromPrice: a.offered[rank]!.price, toPrice: pick.price,
    });
    return { ...r, productId: pick.id };
  });
  return { tight: true, eligible, unranked, substitutions, beforeM2, afterM2, input: substitutions.length ? { ...input, products, requests } : input };
}
