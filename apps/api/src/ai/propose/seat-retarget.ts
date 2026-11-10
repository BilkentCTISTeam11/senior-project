import {
  floatingSeatRetarget, groupCohesion, importanceOf, livingPairRetarget, viewingOf,
  type LayoutInput, type LayoutRelations, type LayoutResult, type LivingPairChange,
} from '@keyif/scene-engine';

/** A solve as the pipeline keeps it: the input it ran on and its result (plus whatever the caller carries along). */
export interface SeatSolve { solverInput: LayoutInput; result: LayoutResult }

/** The scene-engine functions the re-target uses; injectable so the eval metrics can run an older solver build (no `floating`). */
export interface SeatRetargetEngine {
  livingPairRetarget: typeof livingPairRetarget;
  floatingSeatRetarget?: typeof floatingSeatRetarget;
  viewingOf: typeof viewingOf;
  groupCohesion: typeof groupCohesion;
}
const ENGINE: SeatRetargetEngine = { livingPairRetarget, floatingSeatRetarget, viewingOf, groupCohesion };

export interface SeatRetargetDeps<T extends SeatSolve> {
  /** Solves one input (the pipeline's timed layout port). */
  solve: (input: LayoutInput) => Promise<T>;
  /** Whether one more solve fits the time floor; asked before each extra solve. */
  canSolve: () => boolean;
  /** `keepLayoutSolve(next, current)`: whether `next` replaces `current` (more placed, never fewer essentials). */
  keep: (next: SeatSolve, current: SeatSolve) => boolean;
  /** Moved instances: never edited. */
  locked: ReadonlySet<string>;
  engine?: SeatRetargetEngine;
}

/** What each step decided (the eval metrics count them; the pipeline ignores it). */
export interface SeatRetargetLog {
  a?: 'kept' | 'rejected';
  ext?: 'kept' | 'rejected';
}

/**
 * AI-16 A + AI-18 EXT (spec 3.3, rev 2 item 6): the seat-TV re-targets around the plain solve, shared by the pipeline's `solve()`
 * and the eval seat-facing metrics so both apply the same rules.
 *
 * A (`livingPairRetarget`, before a solve, on `relations`, the schema-parsed translated relations): with changes, the re-targeted
 * input is solved once and kept when every changed pair is `viewingOf` ok and the plain solve is not better (`keep`).
 *
 * EXT (`floatingSeatRetarget`, after a solve, on the kept input): wall-less seats the kept solve left outside the band float in
 * front of their TV, all in one extra solve. Kept only when every A and EXT change is `viewingOf` ok on it, the kept solve is not
 * better (`keep`), every essential the kept solve placed is still placed, and the satisfied `groupCohesion` predicates (judged
 * with the kept input's relations on both scenes) strictly increase. `retargeted` collects the A and EXT changes kept.
 *
 * Each extra solve runs only while `canSolve()` (the pipeline's time floor); at most two extra solves per call.
 */
export async function retargetSeats<T extends SeatSolve>(
  plain: T, relations: LayoutRelations | undefined, deps: SeatRetargetDeps<T>, log: SeatRetargetLog = {},
): Promise<T & { retargeted: LivingPairChange[] }> {
  const engine = deps.engine ?? ENGINE;
  let chosen: T & { retargeted: LivingPairChange[] } = { ...plain, retargeted: [] };
  if (!relations) return chosen;
  let chosenRelations = relations;
  const okOn = (changes: readonly LivingPairChange[], solved: SeatSolve) =>
    changes.every((c) => engine.viewingOf(solved.solverInput, solved.result.scene, c.seat, c.tv)?.ok === true);

  if (deps.canSolve()) {
    const pair = engine.livingPairRetarget({ ...plain.solverInput, relations }, { locked: deps.locked });
    if (pair.changes.length > 0) {
      const paired = await deps.solve({ ...plain.solverInput, relations: pair.relations });
      if (okOn(pair.changes, paired) && !deps.keep(plain, paired)) {
        chosen = { ...paired, retargeted: pair.changes };
        chosenRelations = pair.relations;
        log.a = 'kept';
      } else log.a = 'rejected';
    }
  }

  if (engine.floatingSeatRetarget && deps.canSolve()) {
    const ext = engine.floatingSeatRetarget({ ...chosen.solverInput, relations: chosenRelations }, chosen.result.scene, { locked: deps.locked });
    if (ext.changes.length > 0) {
      const floated = await deps.solve({ ...chosen.solverInput, relations: ext.relations });
      const importance = importanceOf(chosen.solverInput);
      const placed = new Set(floated.result.placed.map((i) => i.id));
      const essentialsKept = chosen.result.placed.every((i) => importance.get(i.id)?.essential !== true || placed.has(i.id));
      const judged = chosenRelations.items;
      const cohesionUp =
        engine.groupCohesion(floated.solverInput, floated.result.scene, judged).satisfied >
        engine.groupCohesion(chosen.solverInput, chosen.result.scene, judged).satisfied;
      if (okOn([...chosen.retargeted, ...ext.changes], floated) && !deps.keep(chosen, floated) && essentialsKept && cohesionUp) {
        chosen = { ...floated, retargeted: [...chosen.retargeted, ...ext.changes] };
        log.ext = 'kept';
      } else log.ext = 'rejected';
    }
  }
  return chosen;
}
