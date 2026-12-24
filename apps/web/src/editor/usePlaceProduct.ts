import { createElement, useCallback, useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useSearchParams } from 'react-router';
import {
  countedPlacements,
  DEFAULT_FLOOR_SURFACE_PRODUCT_ID,
  DEFAULT_SPOT_PRODUCT_ID,
  DEFAULT_WALL_SURFACE_PRODUCT_ID,
  defaultSpotLayout,
} from '@keyif/scene-engine';
import { COMPOSE_PARAM_MAX, decodeComposeDraft, type RoomSource } from '@keyif/scene-schema';
import { useMe } from '../auth/auth.api';
import { fetchProductsBatch, type EditorProduct } from './editor.api';
import { type EditorState, useEditorStore } from './editor.store';
import {
  applyDefaultDoors,
  doorProductIdsFor,
  isScanSource,
  newRoomDefaultsEligible,
  usableDefaultDoor,
  usableSurfaceDefault,
} from './newRoomDefaults';
import { placeDecision } from './placementLimit';
import { type ApplyOpeningProduct } from './newRoomDefaults';

// Task 58-A moved `placeDecision` to `placementLimit.ts` (shared with duplicate); re-exported for existing importers.
export { placeDecision };

export function placementSearch(value: unknown): string {
  return typeof value === 'string' && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
    ? `?place=${value}` : '';
}

/**
 * CV2-16c2 §2.2: the editor URL search a creation page (template or configurator) opens: `newRoom=1` asks for the default ceiling
 * spots, `place` keeps a product intent. No other page sets `newRoom`. A configurator hand-off's `compose` draft rides along with a
 * valid `place` (same length cap as `composeSearch`), so a user who had to create a room first still gets the whole group.
 */
export function newRoomSearch(place: unknown, compose?: unknown): string {
  const placed = placementSearch(place);
  if (!placed) return '?newRoom=1';
  const draft = typeof compose === 'string' && compose.length > 0 && compose.length <= COMPOSE_PARAM_MAX ? `&compose=${encodeURIComponent(compose)}` : '';
  return `?newRoom=1&${placed.slice(1)}${draft}`;
}

const NEW_ROOM_SOURCES: ReadonlySet<RoomSource> = new Set(['TEMPLATE', 'CONFIGURATOR_RECT', 'CONFIGURATOR_POLYGON']);

/** The ops guard (§5): a web build with `VITE_DEFAULT_SPOTS=off` places no default spots (existing spots are untouched). */
export const defaultSpotsEnabled = (flag: unknown = import.meta.env.VITE_DEFAULT_SPOTS) => flag !== 'off';

/**
 * Whether the editor may still place default spots into `designId` (§2.2): a room from a template or the configurator, a design
 * that is still empty and unsaved since creation (version 1), without default spots yet, editable, and not switched off by ops.
 */
export function defaultSpotsEligible(
  store: Pick<EditorState, 'designId' | 'room' | 'scene' | 'version' | 'readOnly'>,
  designId: string,
  enabled = defaultSpotsEnabled(),
): boolean {
  return (
    enabled &&
    store.designId === designId &&
    !store.readOnly &&
    store.version === 1 &&
    !!store.room &&
    NEW_ROOM_SOURCES.has(store.room.source) &&
    !!store.scene &&
    store.scene.items.length === 0 &&
    !store.scene.lighting.defaultSpotIds?.length
  );
}

/** The default spot product may be placed: available, a ceiling SPOT with a model (§2.3). Anything else places nothing. */
export function usableDefaultSpot(product: EditorProduct | undefined): product is EditorProduct {
  return (
    !!product &&
    product.id === DEFAULT_SPOT_PRODUCT_ID &&
    product.available !== false &&
    product.fixtureType === 'SPOT' &&
    product.anchorType === 'CEILING' &&
    !!product.asset?.glbUrl
  );
}

/**
 * The editor's single URL-intent consumer (CV2-16c2 §2.2). After load it strips `newRoom`, `place`, `panel`, `focus` and `compose` in ONE
 * replace (a reload or a failed request never replays an intent), then in sequence (1) places the default spots of a new room and
 * (2) places the `place` product. Each step re-checks the store after its fetch.
 */
export function useEditorIntents(designId: string | undefined, loaded: boolean, applyOpeningProduct?: ApplyOpeningProduct) {
  const [params, setParams] = useSearchParams();
  const productId = params.get('place');
  const newRoom = params.get('newRoom') === '1';
  // MOD-3 §3.4: a `?compose=` handoff (the web configurator or the native app) opens the configurator PREFILLED; it never places.
  const compose = params.get('compose');
  const me = useMe();
  const { t } = useTranslation();
  const [notice, setNotice] = useState<ReactNode>(null);
  const [spotsAdded, setSpotsAdded] = useState(0);
  const request = useRef<{ designId: string } | null>(null);
  const mounted = useRef(false);
  useEffect(() => { mounted.current = true; return () => { mounted.current = false; }; }, []);
  // CV2-19 C: the door defaults use the editor's own pick-product hook (`useApplyOpeningProduct`, handed in by the page); the latest
  // closure is read when the doors run.
  const applyRef = useRef(applyOpeningProduct);
  useEffect(() => { applyRef.current = applyOpeningProduct; });

  useEffect(() => {
    if (!loaded) { request.current = null; return; }
    // MOD-3 §3.4: with a `compose` draft the `place` product is only the configurator's entry; nothing is added directly.
    const place = !compose && placementSearch(productId) ? productId! : null;
    // The account is needed only for the `place` step (its quota); default spots never wait for it.
    if (!designId || (!place && !newRoom && !compose) || (place && !me.data) || request.current?.designId === designId) return;
    const current = { designId };
    request.current = current;
    const limit = me.data?.entitlements.placementsPerDesign.limit ?? null;
    // The snapshot at consumption: a design that already has items (a saved one, a WebView remount after a save) gets nothing.
    // CV2-19 C: the spots keep their own gate; the wall, floor and door defaults share one wider gate (scans included), both read once here.
    const snapshot = useEditorStore.getState();
    const spots = newRoom && defaultSpotsEligible(snapshot, designId);
    const defaults = newRoom && newRoomDefaultsEligible(snapshot, designId);
    setParams((previous) => {
      const next = new URLSearchParams(previous);
      for (const key of ['newRoom', 'place', 'panel', 'focus', 'compose']) next.delete(key);
      return next;
    }, { replace: true });
    // Decoded under the 2 kB cap (an invalid or oversized link opens nothing) and handed to the sheet; the user places it.
    if (compose) {
      const decoded = decodeComposeDraft(compose);
      if (!decoded.ok) useEditorStore.setState({ placementNotice: 'editor.modular.composeInvalid' });
      else useEditorStore.getState().openModularSheet({ mode: 'new', draft: decoded.draft });
    }
    const live = () => mounted.current && request.current === current;
    void (async () => {
      let doors: EditorProduct[] = [];
      let scan = false;
      if (spots || defaults) {
        try {
          const fetched = await fetchProductsBatch([
            ...(defaults ? [DEFAULT_WALL_SURFACE_PRODUCT_ID, DEFAULT_FLOOR_SURFACE_PRODUCT_ID, ...doorProductIdsFor(snapshot.room!.source)] : []),
            ...(spots ? [DEFAULT_SPOT_PRODUCT_ID] : []),
          ]);
          const byId = new Map(fetched.map((product) => [product.id, product]));
          const store = useEditorStore.getState();
          if (live()) {
            const gate = defaults && newRoomDefaultsEligible(store, designId);
            const wall = gate && usableSurfaceDefault(byId.get(DEFAULT_WALL_SURFACE_PRODUCT_ID), DEFAULT_WALL_SURFACE_PRODUCT_ID, 'WALL') ? byId.get(DEFAULT_WALL_SURFACE_PRODUCT_ID)! : null;
            const floor = gate && usableSurfaceDefault(byId.get(DEFAULT_FLOOR_SURFACE_PRODUCT_ID), DEFAULT_FLOOR_SURFACE_PRODUCT_ID, 'FLOOR') ? byId.get(DEFAULT_FLOOR_SURFACE_PRODUCT_ID)! : null;
            const spot = byId.get(DEFAULT_SPOT_PRODUCT_ID);
            const spotProduct = spots && usableDefaultSpot(spot) && defaultSpotsEligible(store, designId) ? spot : null;
            if (wall || floor || spotProduct) {
              // Step 1: wall + floor (+ spots when their own gate passes) in ONE store step, one undo step.
              const applied = store.applyNewRoomDefaults({
                wall,
                floor,
                spots: spotProduct ? { product: spotProduct, points: defaultSpotLayout(store.room!).points } : null,
              });
              if (applied.spots > 0) setSpotsAdded(applied.spots);
            }
            if (gate) {
              doors = doorProductIdsFor(store.room!.source).flatMap((doorId) => {
                const candidate = byId.get(doorId);
                return usableDefaultDoor(candidate) ? [candidate] : [];
              });
              scan = isScanSource(store.room!.source);
            }
          }
        } catch {
          // No defaults and no error UI: the room simply opens as it is.
        }
      }
      if (place && live()) {
        try {
          const [product] = await fetchProductsBatch([place]);
          const store = useEditorStore.getState();
          if (!live() || store.designId !== designId || !store.scene) return;
          const decision = placeDecision(product, countedPlacements(store.scene, store.room), limit);
          if (decision === 'no3d') setNotice(t('editor.no3dModel'));
          else if (decision === 'quota') setNotice(createElement('span', null, t('editor.placementLimit'), ' ',
            createElement(Link, { to: '/plans', state: { reason: 'quota' }, className: 'underline' }, t('placement.viewPlans'))));
          else if (product!.isBundle) {
            // OC-42: a set goes in as its pieces, all or nothing; a refusal says why.
            const placed = store.addBundle(product!);
            if (!placed.ok) setNotice(t(placed.reason));
          }
          // CV2-12c-2: asks where and how first when the product has several modes.
          else store.requestPlacement(product!);
        } catch {
          if (live()) setNotice(t('common.error'));
        }
      }
      // Steps 2 and 3: the saved design first (the door POST checks `baseVersion`), then each door through the server path, one at a time.
      if (doors.length > 0 && live()) {
        const log = import.meta.env.DEV ? (message: string) => console.info(`[CV2-19] ${message}`) : undefined;
        // Autosave waits while the doors run (its save would race the door POSTs' `baseVersion`); released in finally.
        useEditorStore.setState((s) => ({ autosaveHold: s.autosaveHold + 1 }));
        try {
          const store = useEditorStore.getState();
          if (store.dirty) {
            const flush = store.flushDesignSave;
            let settled = false;
            // Only the "save busy" answer is retried (up to 3 times, growing pause); a 409, a 422 or any other refusal ends it at once
            // and the doors stay procedural.
            const busy = t('editor.roomHeight.designSaveBusy');
            for (let attempt = 0; flush && !settled && attempt <= 3 && live(); attempt++) {
              if (attempt > 0) await new Promise((resolve) => setTimeout(resolve, 150 * 3 ** (attempt - 1)));
              const answer = await flush();
              settled = answer === null;
              if (!settled && answer !== busy) break;
            }
            if (!settled) {
              log?.('default doors skipped: the design save did not settle');
              return;
            }
          }
          if (!live() || useEditorStore.getState().dirty || useEditorStore.getState().designId !== designId) return;
          await applyDefaultDoors({
            products: doors,
            scan,
            getState: () => useEditorStore.getState(),
            apply: (input) => applyRef.current?.(input) ?? Promise.reject(new Error('no apply hook')),
            live,
            log,
          });
        } catch {
          // The surfaces are applied and saved; the doors stay procedural.
        } finally {
          useEditorStore.setState((s) => ({ autosaveHold: Math.max(0, s.autosaveHold - 1) }));
        }
      }
    })();
  }, [designId, loaded, productId, newRoom, compose, me.data, setParams, t]);
  const dismissSpots = useCallback(() => setSpotsAdded(0), []);
  // The plan limit for the editor's own placements (duplicate, task 58-A): null is unlimited, undefined not loaded yet.
  const limit: number | null | undefined = me.data ? me.data.entitlements.placementsPerDesign.limit : undefined;
  return { notice, spotsAdded, dismissSpots, limit };
}
