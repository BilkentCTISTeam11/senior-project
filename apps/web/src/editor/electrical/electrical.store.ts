import { create } from 'zustand';
import type { ElectricalKind, ElectricalPointFinding, ElectricalSaveIssue } from '@keyif/scene-engine';
import type { ElectricalPoint, SceneDocument } from '@keyif/scene-schema';

/**
 * PRO-V2-12 §7: what the "Elektrik" panel holds beside the scene. It has no history and no draft of a point: every finished step is one `commit()` of
 * the scene (`electricalActions`). `place` changes with the pointer and is read by the plan and by the line over it only.
 */
export type ElectricalRefusal = ElectricalPointFinding | ElectricalSaveIssue['code'] | 'NO_FREE_PLACE' | 'LOCKED';
export type ElectricalPlace = Pick<ElectricalPoint, 'on' | 'along'> & { refusal: ElectricalRefusal | null };
/** Where a sentence belongs: over the plan, or in the panel. */
export type ElectricalSource = 'plan' | 'panel';

interface State {
  selectedId: string | null;
  /** The kind of the point that is being placed. */
  placing: ElectricalKind | null;
  /** The point that is being dragged. */
  gesture: { id: string } | null;
  /** Where the point stands now that is being placed or dragged. */
  place: ElectricalPlace | null;
  /** The points under one tap. */
  choices: readonly string[];
  refused: { refusal: ElectricalRefusal; from: ElectricalSource } | null;
  /** The scene right after a point was deleted: as long as it is the scene, "Geri al" is the undo of that step. */
  deleted: { scene: SceneDocument; from: ElectricalSource; name: string } | null;
  said: { sentence: string; count: number };
  /** What gets the focus after a step that took the focused control off the page: `card`, `list`, `kind:<kind>` or `row:<id>`. A new object each time. */
  focus: { on: string } | null;
}

const IDLE: State = { selectedId: null, placing: null, gesture: null, place: null, choices: [], refused: null, deleted: null, said: { sentence: '', count: 0 }, focus: null };

export const useElectricalEdit = create<State>(() => IDLE);

const set = useElectricalEdit.setState;
export const electricalUi = {
  reset: () => set(IDLE),
  select: (selectedId: string | null) => set({ selectedId, choices: [], refused: null, ...(selectedId === null ? {} : { focus: { on: 'card' } }) }),
  startPlacing: (placing: ElectricalKind) => set({ placing, gesture: null, place: null, choices: [], refused: null, deleted: null }),
  /** Ends what has been begun with the pointer and is not in the scene: a kind without a place, a drag, an open list. */
  cancel: () => set(({ placing, choices }) => ({
    placing: null, gesture: null, place: null, choices: [], refused: null,
    ...(placing ? { focus: { on: `kind:${placing}` } } : choices[0] ? { focus: { on: `row:${choices[0]}` } } : {}),
  })),
  /** Ends a press or a drag; a chosen kind stays chosen. */
  lift: () => set({ gesture: null, place: null }),
  say: (sentence: string) => set((s) => ({ said: { sentence, count: s.said.count + 1 } })),
};
/** Whether Escape has something to end here. */
export const electricalBusy = (): boolean => {
  const { placing, gesture, choices } = useElectricalEdit.getState();
  return placing !== null || gesture !== null || choices.length > 0;
};
