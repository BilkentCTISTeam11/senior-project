import { useEffect, useRef } from 'react';
import { countedPlacements } from '@keyif/scene-engine';
import { onPlacePendingQueued, takePlacePending, type PlacePendingMessage } from '../embed/placePending';
import { postToHost } from '../embed/host';
import { fetchProductsBatch } from './editor.api';
import { useEditorStore } from './editor.store';
import {
  handoffHandled,
  keyPlaced,
  markHandoffHandled,
  pendingKeyId,
  pendingStorageKey,
  PENDING_TRAY_MAX,
  readPendingEntries,
  writePendingEntries,
  type PendingPlacement,
} from './pendingPlacements';
import { placeDecision } from './placementLimit';

/** A product the tray can ever hold: available, with a model, and not a bundle (bundles go through `addBundle`, never `addItem`). */
function trayable(product: { available?: boolean; asset?: { glbUrl?: string | null } | null; bundleMembers?: readonly unknown[] } | undefined): boolean {
  return !!product && product.available !== false && !!product.asset?.glbUrl && !product.bundleMembers?.length;
}

/**
 * M9-1f part 2 (editor side). Hydrates the persisted tray of the loaded design, keeps it saved while it changes (and follows another tab's
 * change through `storage` events, so two tabs never resurrect a removed chip), and takes the host's one-shot `placePending` hand-off
 * for THIS design: every product (deduplicated) becomes a tray chip once per `handoffId`, with one quota check per item. Nothing is added
 * to the scene at hand-off time, so a reload before Save loses nothing; the user places each chip. The handoff id is recorded and
 * acknowledged only after the chips are persisted, so a page that dies half way is re-sent the list and one that finished never gets a
 * second copy. A hand-off for another design is neither handled nor acknowledged.
 *
 * `limit`: the plan's placements per design (null unlimited, undefined while the account is loading: the hand-off then waits).
 */
export function usePendingPlacements(designId: string | undefined, loaded: boolean, limit: number | null | undefined): void {
  const hydrated = useRef<string | null>(null);
  const inflight = useRef(new Set<string>());

  // 1. Hydrate the persisted tray, once per design. A missing, unavailable or model-less product is dropped from it.
  useEffect(() => {
    if (!loaded || !designId || hydrated.current === designId) return;
    hydrated.current = designId;
    const entries = readPendingEntries(designId);
    useEditorStore.setState({ pendingPlacements: entries });
    const ids = [...new Set(entries.map((e) => e.productId))];
    if (ids.length === 0) return;
    void fetchProductsBatch(ids)
      .then((products) => {
        const store = useEditorStore.getState();
        if (store.designId !== designId) return;
        store.addProducts(products);
        const usable = new Set(products.filter((p) => trayable(p)).map((p) => p.id));
        for (const entry of store.pendingPlacements) if (!usable.has(entry.productId)) store.removePendingPlacement(entry.id);
      })
      .catch(() => {
        // Offline: the chips stay (named "Ürün") and are re-checked when they are used.
      });
  }, [loaded, designId]);

  // 2. Keep the record in step with the tray (after hydration only, so a fresh load never wipes it).
  useEffect(() => {
    if (!loaded || !designId) return;
    return useEditorStore.subscribe((state, previous) => {
      if (state.pendingPlacements !== previous.pendingPlacements && state.designId === designId && hydrated.current === designId)
        writePendingEntries(designId, state.pendingPlacements);
    });
  }, [loaded, designId]);

  // 2b. Another tab changed this design's tray: follow it (the key is only written when the content changed, so there is no echo).
  useEffect(() => {
    if (!loaded || !designId) return;
    const onStorage = (event: StorageEvent) => {
      if (event.key !== pendingStorageKey(designId) || hydrated.current !== designId) return;
      useEditorStore.setState({ pendingPlacements: readPendingEntries(designId) });
    };
    window.addEventListener('storage', onStorage);
    return () => window.removeEventListener('storage', onStorage);
  }, [loaded, designId]);

  // 3. The host's hand-off.
  useEffect(() => {
    if (!loaded || !designId || limit === undefined) return;
    const ack = (handoffId: string) => postToHost({ type: 'placePendingAck', handoffId });
    const handle = async (message: PlacePendingMessage) => {
      if (handoffHandled(designId, message.handoffId)) return ack(message.handoffId);
      if (inflight.current.has(message.handoffId)) return;
      inflight.current.add(message.handoffId);
      try {
        // M9-1f B1: `items` (when the host sent them) are one chip each: a keyed one is unique by its key, an unkeyed one by its product. An older
        // host sends `productIds` only: one chip per product, as before.
        const sent: { productId: string; key?: string | undefined }[] = message.items ?? message.productIds.map((productId) => ({ productId }));
        const raw = sent.map((item) => ({ productId: item.productId.toLowerCase(), key: item.key }));
        const seen = new Set<string>();
        const wanted = raw.filter((item) => {
          const identity = item.key ?? `p:${item.productId}`;
          if (seen.has(identity)) return false;
          seen.add(identity);
          return true;
        });
        const products = await fetchProductsBatch([...new Set(wanted.map((item) => item.productId))]);
        const live = useEditorStore.getState();
        // A design that closed or turned read-only meanwhile gets nothing; the host re-sends after its next `ready`.
        if (live.designId !== designId || !live.scene || !live.room || live.readOnly) return;
        live.addProducts(products);
        const byId = new Map(products.map((p) => [p.id.toLowerCase(), p]));
        let used = countedPlacements(live.scene, live.room);
        const queued: { productId: string; source: PendingPlacement['source']; key?: string }[] = [];
        const inTray = new Set(useEditorStore.getState().pendingPlacements.map((e) => e.id));
        let skipped = 0;
        for (const item of wanted) {
          // A keyed chip that is already in the tray or was placed before is not a new item: neither added nor counted as skipped.
          if (item.key && (inTray.has(pendingKeyId(item.key)) || keyPlaced(designId, item.key))) continue;
          const product = byId.get(item.productId);
          // A keyed chip may rest on a scanned carrier and then be a free matcher placement (owner decision 2026-11-15), so only whether the tray can hold
          // it is judged here (a model, available, not a bundle); its quota decision is made again when it is placed (`placePendingPlacement`), and it
          // does not use up a slot meanwhile. An unkeyed chip is always a counted placement: one quota check per chip.
          if (!product || !trayable(product) || (!item.key && placeDecision(product, used, limit) !== 'place')) {
            skipped += 1;
            continue;
          }
          queued.push({ productId: product.id, source: message.source ?? 'capture', ...(item.key ? { key: item.key } : {}) });
          if (!item.key) used += 1;
        }
        const room = Math.max(0, PENDING_TRAY_MAX - useEditorStore.getState().pendingPlacements.length);
        skipped += Math.max(0, queued.length - room);
        useEditorStore.getState().addPendingPlacements(queued.slice(0, room));
        useEditorStore.getState().setPendingSkipped(skipped);
        writePendingEntries(designId, useEditorStore.getState().pendingPlacements);
        markHandoffHandled(designId, message.handoffId);
        ack(message.handoffId);
      } catch {
        // Offline or a server error: nothing was recorded, so the host's next `ready` brings the list again.
        useEditorStore.setState((s) => ({ placementNotice: 'common.error', placementNoticeSeq: s.placementNoticeSeq + 1 }));
      } finally {
        inflight.current.delete(message.handoffId);
      }
    };
    const drain = () => { for (const message of takePlacePending(designId)) void handle(message); };
    drain();
    return onPlacePendingQueued(drain);
  }, [loaded, designId, limit]);
}
