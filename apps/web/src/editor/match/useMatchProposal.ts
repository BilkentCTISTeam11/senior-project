import { useEffect, useRef } from 'react';
import { isApiError } from '../../api/client';
import { fetchProductsBatch } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { claimMatchApply, fetchMatch, isMatchDisabled, matchWebEnabled } from './match.api';
import { useMatchStore } from './match.store';
import { autoPicks, isFreshDesign } from './matchPlan';

/** The editor polls a QUEUED/RUNNING run every 5 s for at most 5 minutes (spec 4.1). */
export const MATCH_POLL_MS = 5_000;
export const MATCH_POLL_MAX_MS = 5 * 60_000;

/** True while the editor is quiet enough for an automatic apply (spec 4.1): nothing the user or a save is doing. */
export function editorIsQuiet(): boolean {
  const s = useEditorStore.getState();
  return !s.dirty && s.aiPhase === 'idle' && s.autosaveHold === 0 && !s.roomSavePending && s.sheet === null && !s.readOnly && s.placementLimit !== undefined;
}

export interface MatchAutoDeps {
  roomId: string;
  designId: string;
  /** Saves the open design without ever navigating away (a quota refusal is a plain failure); resolves to an error text or null. */
  save: () => Promise<string | null>;
  newApplyId?: () => string;
}

/**
 * The automatic apply (spec 4.1), exported for tests. Never claims unless something would be placed; after the claim it re-checks that the
 * editor is still on the scene the plan was made for; success is a saved version greater than the claimed one; a failed save removes
 * exactly what the apply placed (an undo only while the scene is still the applied one).
 */
export async function runAutoApply(deps: MatchAutoDeps, applied: Set<string>): Promise<'applied' | 'skipped' | 'failed'> {
  const ui = useMatchStore.getState();
  const proposal = ui.proposal;
  if (!proposal || !ui.runId || ui.stale || ui.disabled || (ui.status !== 'READY' && ui.status !== 'PARTIAL')) return 'skipped';
  const key = `${deps.designId}:${ui.runId}`;
  const store0 = useEditorStore.getState();
  if (applied.has(key) || !store0.scene || !store0.room || store0.designId !== deps.designId) return 'skipped';
  if (!editorIsQuiet() || !isFreshDesign(store0.scene, ui.design)) return 'skipped';
  const picks = autoPicks(proposal);
  if (picks.length === 0) return 'skipped';
  applied.add(key);
  const runId = ui.runId;
  try {
    store0.addProducts(await fetchProductsBatch([...new Set(picks.map((p) => p.productId))]));
  } catch {
    applied.delete(key);
    return 'skipped';
  }
  const s0 = useEditorStore.getState().scene;
  const preview = useEditorStore.getState().previewMatchPicks(picks);
  if (!preview || preview.placed.length === 0) return 'skipped'; // nothing to place: no claim (a failed fetch or a refusal never burns it)
  try {
    await claimMatchApply(deps.roomId, { designId: deps.designId, runId, designVersion: useEditorStore.getState().version, applyId: (deps.newApplyId ?? (() => crypto.randomUUID()))() });
  } catch (error) {
    useMatchStore.getState().setNotice('pending');
    if (isApiError(error) && (error.code === 'VERSION_CONFLICT' || error.code === 'DESIGN_NOT_FRESH')) void refreshMatch(deps.roomId);
    return 'skipped';
  }
  // The claim is a network call: the user may have done something meanwhile. The claim stays, nothing is applied.
  const now = useEditorStore.getState();
  if (now.scene !== s0 || !editorIsQuiet()) {
    useMatchStore.getState().setNotice('pending');
    return 'skipped';
  }
  const claimedVersion = now.version;
  const plan = now.applyMatchPicks(picks);
  if (!plan || plan.placed.length === 0) return 'skipped';
  const appliedScene = useEditorStore.getState().scene;
  const placedIds = plan.placed.map((p) => p.itemId);
  const error = await deps.save();
  const after = useEditorStore.getState();
  if (error === null && after.version > claimedVersion) {
    useMatchStore.getState().setAuto({ itemIds: placedIds, appliedScene: after.scene });
    void refreshMatch(deps.roomId);
    return 'applied';
  }
  // The save did not happen: take back exactly what was applied (the claim stays, so nothing is applied twice).
  if (after.scene === appliedScene) after.undo();
  else after.revertMatch({ proposal, decisions: undefined }, placedIds);
  useMatchStore.getState().setNotice('saveFailed');
  after.openSheet('match');
  return 'failed';
}

export async function refreshMatch(roomId: string): Promise<void> {
  try {
    useMatchStore.getState().setSnapshot(await fetchMatch(roomId));
  } catch (error) {
    if (isMatchDisabled(error)) useMatchStore.getState().setDisabled();
  }
}

/**
 * M9-4 P1c (spec 4.1): loads the matcher's proposal of the open design's room, polls while it is computed, and runs the automatic apply
 * (today it never fires: the matcher produces no AUTO entry). Inert unless the web flag is on and the design is editable.
 */
export function useMatchProposal(args: { roomId: string | undefined; designId: string | undefined; editable: boolean; hasScan: boolean; save: () => Promise<string | null> }): void {
  const { roomId, designId, editable, hasScan, save } = args;
  const active = matchWebEnabled() && editable && !!roomId && !!designId && hasScan;
  const applied = useRef(new Set<string>());
  const saveRef = useRef(save);
  useEffect(() => {
    saveRef.current = save;
  });

  useEffect(() => {
    if (!active) return;
    useMatchStore.getState().reset(roomId!, designId!);
    let stopped = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const startedAt = Date.now();
    const tick = async () => {
      try {
        const snapshot = await fetchMatch(roomId!);
        if (stopped) return;
        useMatchStore.getState().setSnapshot(snapshot);
        if ((snapshot.status === 'QUEUED' || snapshot.status === 'RUNNING') && Date.now() - startedAt < MATCH_POLL_MAX_MS) timer = setTimeout(() => void tick(), MATCH_POLL_MS);
      } catch (error) {
        if (isMatchDisabled(error)) useMatchStore.getState().setDisabled();
        // Any other failure is quiet: the editor works without the matcher.
      }
    };
    void tick();
    // Polling stops on unmount (the WebView's visibility events are unreliable); a hidden tab only pauses the next tick.
    const onVisible = () => {
      if (document.visibilityState === 'visible' && !stopped && !timer && Date.now() - startedAt < MATCH_POLL_MAX_MS) void tick();
    };
    document.addEventListener('visibilitychange', onVisible);
    return () => {
      stopped = true;
      if (timer) clearTimeout(timer);
      document.removeEventListener('visibilitychange', onVisible);
      useMatchStore.getState().reset(null, null);
    };
  }, [active, roomId, designId]);

  // The room changed under the proposal (a room form save): ask again, the run may be stale.
  const room = useEditorStore((s) => s.room);
  const firstRoom = useRef(room);
  useEffect(() => {
    if (!active) return;
    if (firstRoom.current === room) return;
    firstRoom.current = room;
    void refreshMatch(roomId!);
  }, [active, room, roomId]);

  // The automatic apply: whenever something it depends on changes.
  const proposal = useMatchStore((s) => s.proposal);
  const runId = useMatchStore((s) => s.runId);
  const stale = useMatchStore((s) => s.stale);
  const design = useMatchStore((s) => s.design);
  const dirty = useEditorStore((s) => s.dirty);
  const limit = useEditorStore((s) => s.placementLimit);
  const hold = useEditorStore((s) => s.autosaveHold);
  const sheet = useEditorStore((s) => s.sheet);
  useEffect(() => {
    if (!active || !proposal) return;
    void runAutoApply({ roomId: roomId!, designId: designId!, save: () => saveRef.current() }, applied.current);
  }, [active, proposal, runId, stale, design, dirty, limit, hold, sheet, roomId, designId]);
}
