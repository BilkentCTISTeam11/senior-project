import { useEffect, useRef } from 'react';
import { isApiError } from '../../api/client';
import { fetchProductsBatch } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { claimMatchApply, fetchMatch, isMatchDisabled, matchWebEnabled } from './match.api';
import { bumpCarrierLookup, setCarrierLookup, setCarrierProducts, setOnKeyPlaced, type CarrierLookupResult } from './carrierPlacement';
import { useMatchStore } from './match.store';
import { applyFrontVeto, autoPicks, isFreshDesign } from './matchPlan';

/** The editor polls a QUEUED/RUNNING run every 5 s for at most 5 minutes (spec 4.1). */
export const MATCH_POLL_MS = 5_000;
export const MATCH_POLL_MAX_MS = 5 * 60_000;

/** True while the editor is quiet enough for an automatic apply (spec 4.1): nothing the user or a save is doing. */
export function editorIsQuiet(): boolean {
  const s = useEditorStore.getState();
  return !s.dirty && s.aiPhase === 'idle' && s.autosaveHold === 0 && !s.roomSavePending && s.sheet === null && !s.readOnly;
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
  const s0 = store0.scene;
  try {
    store0.addProducts(await fetchProductsBatch([...new Set(picks.map((p) => p.productId))]));
  } catch {
    applied.delete(key);
    return 'skipped';
  }
  // The user may have acted during the product fetch: the claim is only spent on a scene still quiet and unchanged.
  if (useEditorStore.getState().scene !== s0 || !editorIsQuiet()) {
    applied.delete(key);
    return 'skipped';
  }
  // M9-7a R7: a size-AUTO entry of a fronted product that fits the box only turned sideways is not placed by itself (one tap in the sheet instead). It runs
  // here, after the products are loaded: `autoPicks` only decides what to fetch.
  const quiet = useEditorStore.getState();
  const kept = quiet.room && quiet.scene ? applyFrontVeto(picks, { room: quiet.room, scene: quiet.scene, products: quiet.products }) : picks;
  if (kept.length === 0) return 'skipped'; // everything vetoed: no claim
  const preview = useEditorStore.getState().previewMatchPicks(kept);
  if (!preview || preview.placed.length === 0) return 'skipped'; // nothing to place: no claim (a failed fetch or a refusal never burns it)
  try {
    await claimMatchApply(deps.roomId, { designId: deps.designId, runId, designVersion: useEditorStore.getState().version, applyId: (deps.newApplyId ?? (() => crypto.randomUUID()))() });
  } catch (error) {
    useMatchStore.getState().setNotice('pending');
    if (isApiError(error) && (error.code === 'VERSION_CONFLICT' || error.code === 'DESIGN_NOT_FRESH')) refreshMatch(deps.roomId);
    return 'skipped';
  }
  // The claim is a network call: the user may have done something meanwhile. The claim stays, nothing is applied.
  const now = useEditorStore.getState();
  if (now.scene !== s0 || !editorIsQuiet()) {
    useMatchStore.getState().setNotice('pending');
    return 'skipped';
  }
  const claimedVersion = now.version;
  const plan = now.applyMatchPicks(kept);
  if (!plan || plan.placed.length === 0) return 'skipped';
  const appliedScene = useEditorStore.getState().scene;
  const placedIds = plan.placed.map((p) => p.itemId);
  const error = await deps.save();
  const after = useEditorStore.getState();
  if (error === null && after.version > claimedVersion) {
    // The scene the apply produced (not the one after the save: a user edit made while the save ran must not be undone by "Geri al").
    useMatchStore.getState().setAuto({ itemIds: placedIds, appliedScene });
    refreshMatch(deps.roomId);
    return 'applied';
  }
  // The save did not happen: take back exactly what was applied (the claim stays, so nothing is applied twice).
  if (after.scene === appliedScene) after.undo();
  else after.revertMatch({ proposal, decisions: undefined }, placedIds);
  useMatchStore.getState().setNotice('saveFailed');
  after.openSheet('match');
  return 'failed';
}

/**
 * M9-4 P3 / M9-1f B1: the carrier of a tray chip's key, read from the proposal on show at tap time, else from the last proposal's surface lane (a re-run
 * drops the proposal for a while; the carrier by key stays valid and the placement re-checks the host). `pending` only while a run is being prepared
 * and the poll has not given up (the chip says so and takes the host pick); `undefined` when there is nothing to use (no proposal, key, carrier or a
 * disabled matcher, or the poll gave up): today's host pick. Exported for tests.
 */
export function carrierLookupFor(key: string): CarrierLookupResult {
  const ui = useMatchStore.getState();
  if (ui.disabled) return undefined;
  const found = (ui.proposal?.surface ?? ui.lastSurface)?.find((item) => item.key === key);
  const carrier = found?.carrier;
  if (carrier) return { carrierId: carrier.carrierId, carrierCategory: carrier.carrierCategory, local: carrier.local, candidateProductIds: found.candidates.map((c) => c.productId) };
  return !ui.proposal && !ui.gaveUp && (ui.status === 'QUEUED' || ui.status === 'RUNNING') ? 'pending' : undefined;
}

/** The products the (proposal on show, else last) surface lane offers for a carrier, all entries of it merged (the server merges them the same way). */
export function carrierProductsFor(carrierId: string): readonly string[] | undefined {
  const ui = useMatchStore.getState();
  if (ui.disabled) return undefined;
  const ids = (ui.proposal?.surface ?? ui.lastSurface)?.filter((item) => item.carrier?.carrierId === carrierId).flatMap((item) => item.candidates.map((c) => c.productId));
  return ids && ids.length > 0 ? ids : undefined;
}

/** A keyed chip was placed: the decision `accepted` goes to the run of the proposal on show, only for a key that proposal lists (one unknown key would fail its batch). */
export function keyPlacedDecision(key: string): void {
  const ui = useMatchStore.getState();
  if (!ui.runId || ui.disabled || !ui.proposal?.surface.some((item) => item.key === key)) return;
  ui.decide([{ capturedId: key, state: 'accepted' }], ui.runId);
}

/** The poll of the open design's room: one at a time, a fresh cap per (re)start, paused while the tab is hidden, rescheduled after a transient error. */
const poller: { roomId: string | null; timer: ReturnType<typeof setTimeout> | undefined; startedAt: number } = { roomId: null, timer: undefined, startedAt: 0 };

function stopPolling(): void {
  if (poller.timer) clearTimeout(poller.timer);
  poller.timer = undefined;
  poller.roomId = null;
}

async function pollTick(roomId: string): Promise<void> {
  poller.timer = undefined;
  if (poller.roomId !== roomId) return;
  const again = () => {
    if (poller.roomId !== roomId) return;
    if (Date.now() - poller.startedAt < MATCH_POLL_MAX_MS) poller.timer = setTimeout(() => void pollTick(roomId), MATCH_POLL_MS);
    else useMatchStore.getState().setGaveUp(true);
  };
  // A hidden tab only waits (the WebView's visibility events are unreliable, so the cap and the unmount are what really stop it).
  if (typeof document !== 'undefined' && document.visibilityState === 'hidden') return again();
  try {
    const snapshot = await fetchMatch(roomId);
    if (poller.roomId !== roomId) return; // unmounted or another room meanwhile
    useMatchStore.getState().setSnapshot(snapshot);
    // A computing run and a stale proposal (the room changed after the run: a new run is on its way) are both polled, up to the cap.
    if (snapshot.stale || snapshot.status === 'QUEUED' || snapshot.status === 'RUNNING') again();
  } catch (error) {
    if (isMatchDisabled(error)) {
      useMatchStore.getState().setDisabled();
      return;
    }
    again(); // a transient error does not end the poll
  }
}

/** Starts (or restarts, with a fresh cap) polling the room's match run. */
export function startPolling(roomId: string): void {
  if (poller.timer) clearTimeout(poller.timer);
  poller.roomId = roomId;
  poller.startedAt = Date.now();
  useMatchStore.getState().setGaveUp(false);
  void pollTick(roomId);
}

/** Asks again now and keeps asking while the run is computing or stale (after a room edit, an apply or a refused claim). */
export function refreshMatch(roomId: string): void {
  if (useMatchStore.getState().roomId === roomId) startPolling(roomId);
}

/**
 * M9-4 P1c (spec 4.1): loads the matcher's proposal of the open design's room, polls while it is computed, and runs the automatic apply
 * (it fires only for AUTO entries, which the matcher emits only under an owner-approved table, P1d-2). Inert unless the web flag is on and the design is editable.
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
    // B1/P3: the tray's keyed chips find their carrier in the proposal on show, and a placed chip records its decision.
    setCarrierLookup(carrierLookupFor);
    setCarrierProducts(carrierProductsFor);
    setOnKeyPlaced(keyPlacedDecision);
    startPolling(roomId!);
    return () => {
      stopPolling();
      setCarrierLookup(null);
      setCarrierProducts(null);
      setOnKeyPlaced(null);
      useMatchStore.getState().reset(null, null);
    };
  }, [active, roomId, designId]);

  // The tray's chips word their carrier from the proposal on show: tell it when that changes.
  const shown = useMatchStore((s) => s.proposal);
  useEffect(() => {
    if (active) bumpCarrierLookup();
  }, [active, shown]);

  // The room changed under the proposal (a room form save): ask again, the run may be stale.
  const room = useEditorStore((s) => s.room);
  const firstRoom = useRef(room);
  useEffect(() => {
    if (!active) return;
    if (firstRoom.current === room) return;
    firstRoom.current = room;
    refreshMatch(roomId!);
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
