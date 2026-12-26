import { editorKeydown } from './editorShortcuts';
import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { useQueryClient } from '@tanstack/react-query';
import { isApiError } from '../api/client';
import { Alert } from '../components/ui/Alert';
import { ToastViewport, useToastStore } from '../components/ui/Toast';
import { fetchModularCatalogueForScene, fetchProductsBatch, fetchTemplateCatalog, missingSceneCapabilities, useDesign, useRoom, useSaveDesign, type DesignWithEvaluation, type RoomView } from './editor.api';
import { saveSkipped, useEditorStore } from './editor.store';
import { createSaveRepairs } from './saveRepairs';
import { roomSaveRuns, roomSavesEnd } from './roomSaves';
import { DesignConflictNotice } from './conflict/DesignConflictNotice';
import { useDesignSync, type DesignSave } from './conflict/useDesignSync';
import { useFrozenDuringRunDrag } from './useFrozenDuringRunDrag';
import { blockedSaveReason, onlyWithdrawn } from './issues';
import { placedProductName } from './placedProductName';
import { EditorShell } from './EditorShell';
import { ShareDialog } from './share/ShareDialog';
import { editorProductIds } from './surfaceProducts';
import { useChatPlacement } from './useChatPlacement';
import { useAiPanelResume } from './ai-panel/useAiPanelResume';
import { useEditorDeepLink } from './useEditorDeepLink';
import { useEditorGestureLock } from './useEditorGestureLock';
import { useApplyOpeningProduct } from './useOpeningsPersist';
import { useEditorIntents } from './usePlaceProduct';
import { usePendingPlacements } from './usePendingPlacements';
import { DefaultSpotsNotice, useDefaultSpotCount } from './defaultSpotsUi';
import { toErrorText } from '../lib/errorText';
import { usePrefetchCategoryTrees } from '../catalog/categories.api';
import { externalEditorProducts, holdsExternalItems, removedExternalProducts, useDesignExternalProducts } from './external/externalItems';
import { useMatchProposal } from './match/useMatchProposal';
import { BakeProgressHud } from './bake/BakeProgressHud';
import { listDesignBakes } from './bake/bake.api';
import { useBakeStore } from './bake/bake.store';
import { useBakeInvalidation } from './bake/useBakeInvalidation';

// FR-DSN-11. Owner decision 2026-11-11 (ClickUp z8tj1hf692): 10 s idle instead of 2 min, so an edit reaches the server
// before the user leaves or wonders whether it was kept.
const AUTOSAVE_IDLE_MS = 10_000;

/**
 * Screens 10–13 — Design editor [FR-DSN-01…04, 10, 11, 15…18, 20, 22, 23, 25, 26 · FR-MOB-05].
 * Full-bleed viewport with floating chrome (Figma "Web Screens", IKEA-Kreativ style):
 * top-left menu + save · top-right running total + summary · right tool rail with panels ·
 * bottom-left Kamera menu (views and the tour) · reset view · bottom-right undo/redo.
 */
/** How long a save-failed banner stays (task 59: the same 8 s as the issue pills). */
const SAVE_ERROR_MS = 8000;

export function EditorPage() {
  const { t } = useTranslation();
  const { designId } = useParams();
  const navigate = useNavigate();
  // Task 65: the page does not zoom, scroll or rubber-band while the editor is open (restored on leaving).
  useEditorGestureLock();
  const design = useDesign(designId);
  usePrefetchCategoryTrees(); // CV2-22: both category trees are warm before the catalogue sheet needs them
  const room = useRoom(design.data?.roomId);
  const save = useSaveDesign(designId);
  const qc = useQueryClient();
  // Read fresh: `runSave` can wait, and two callers that waited together must not both send.
  const sending = useRef(false);
  const applyOpeningProduct = useApplyOpeningProduct();
  // CV3-05a3 phone test: held while a run drag writes the scene every frame (a page render re-configures the canvas).
  const store = useFrozenDuringRunDrag((s) => s);
  // CV3-01a (review C-F10): a design that needs a scene capability this build lacks opens read-only, so nothing is
  // edited that could never be saved.
  const outdatedScene = design.data ? missingSceneCapabilities(design.data.scene).length > 0 : false;
  const loaded = useEditorStore((s) => s.designId === designId && s.scene !== null && (!s.readOnly || outdatedScene));
  const editable = loaded && !outdatedScene;
  useEditorDeepLink(designId, editable);
  useAiPanelResume(designId, editable);
  const chatPlacementNotice = useChatPlacement(designId, editable, applyOpeningProduct);
  const [shareOpen, setShareOpen] = useState(false);
  // S1-02 §3: presentation mode closes the share dialog on entry, shows no toast and drops any toast raised meanwhile.
  const presenting = useEditorStore((s) => s.presenting);
  useEffect(
    () =>
      useEditorStore.subscribe((s, previous) => {
        if (s.presenting && !previous.presenting) setShareOpen(false);
      }),
    [],
  );
  useEffect(() => {
    if (!presenting) return;
    useToastStore.setState({ toasts: [] });
    const unsubscribe = useToastStore.subscribe((s) => {
      if (s.toasts.length > 0) useToastStore.setState({ toasts: [] });
    });
    return () => {
      unsubscribe();
      useToastStore.setState({ toasts: [] });
    };
  }, [presenting]);
  const { notice: placeNotice, spotsAdded, dismissSpots, limit: placementLimit } = useEditorIntents(designId, editable, applyOpeningProduct);
  // M9-1f part 2: the per-design "Yerleştirilecekler" tray and the host's one-shot `placePending` hand-off.
  usePendingPlacements(designId, editable, placementLimit);
  // The notice goes once no default spot is left (removed, or the placement undone).
  const liveSpots = useDefaultSpotCount();
  // Task 58-A: duplicate (toolbar and Ctrl+D) reads the same plan limit as the catalogue from the store; undefined
  // while the plan is loading, and cleared when the editor goes away.
  useEffect(() => {
    useEditorStore.setState({ placementLimit });
    return () => useEditorStore.setState({ placementLimit: undefined });
  }, [placementLimit]);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  // CV3-01a: the API refused this build's save (the design needs a scene capability it lacks): no further saves.
  const outdated = useRef(false);
  // A save refused as too large (413) or over the plan quota stops autosave until a manual save succeeds.
  const autosaveOff = useRef(false);
  // Task 68: the route's design id, read fresh by `runSave` (its closure may be older than the latest navigation).
  const routeIdRef = useRef(designId);
  useEffect(() => {
    routeIdRef.current = designId;
  });
  // Task 68 (G3): the page stays mounted when the route goes from one design to another, so the page-local state of the
  // old design is reset here (declared before the load effect; the first mount is a no-op).
  const previousDesignId = useRef(designId);
  useEffect(() => {
    if (previousDesignId.current === designId) return;
    previousDesignId.current = designId;
    setShareOpen(false);
    setLoadError(null);
    setSaveError(null);
    outdated.current = false;
    autosaveOff.current = false;
  }, [designId]);

  // PRO-V1-8: the owner's off-platform products: what the scene holds, and what the project of this home offers. A failed read never stops
  // the design from opening: the boxes come from the items themselves, and the sheets say that names and prices are missing.
  const wantsExternal = Boolean(design.data && (design.data.features?.externalProducts || holdsExternalItems(design.data.scene)));
  const external = useDesignExternalProducts(designId, wantsExternal);
  // Only a design that holds some waits for them; otherwise the read just adds the "Platform dışı" chip when it arrives.
  const externalReady = Boolean(design.data) && (!holdsExternalItems(design.data!.scene) || external.data !== undefined || external.isError);
  const externalData = external.data;
  const externalFailed = external.isError;
  // Read by the load below when it finishes: a list that arrives meanwhile must not start the load again.
  const externalDataRef = useRef(externalData);
  useEffect(() => {
    externalDataRef.current = externalData;
  });
  // GENEL-15: a load in place clears what the store holds of the project; the effect below puts it back.
  const loadSeq = useEditorStore((s) => s.loadSeq);
  useEffect(() => {
    const { scene, products, takeExternalProducts } = useEditorStore.getState();
    if (!loaded || !scene || !wantsExternal) return;
    // Also after a later read: a product added, renamed, resized or given a photo shows at once.
    if (externalData) {
      const rows = [...externalData.placeable, ...externalData.placed];
      takeExternalProducts([...externalEditorProducts(scene, rows, t('editor.external.nameless')), ...removedExternalProducts(scene, rows, products)]);
    }
    useEditorStore.setState({ externalProject: externalData?.project ?? null, externalFailed: externalFailed && !externalData });
  }, [loaded, loadSeq, wantsExternal, externalData, externalFailed, t]);

  // Load: design + room + catalog snapshot for every product in the scene. The returned step puts them into the store, so that a caller can
  // still decide after the reads (GENEL-15: the same step loads a newer version in place).
  const prepareLoad = useCallback(async (design: DesignWithEvaluation, room: RoomView) => {
    const outdatedDesign = missingSceneCapabilities(design.scene).length > 0;
    // Items, plus the surface and door/window products the scene refers to (46b, 50-A).
    const products = await fetchProductsBatch(editorProductIds(design.scene, room.document), { saved: true });
    // CV3-01b §6.1: the template catalogue from the §5 reads (no request without template products).
    const templates = await fetchTemplateCatalog(design.scene, products);
    // MOD-3 §3.1: the design-scoped modular catalogue (null without a group or when the flag is off: groups are then read-only).
    const modular = await fetchModularCatalogueForScene(design.id, design.scene);
    return () => {
      const list = externalDataRef.current;
      useEditorStore.getState().load({
        designId: design.id,
        roomId: room.id,
        name: design.name,
        version: design.version,
        room: room.document,
        scene: design.scene,
        products: [...products, ...externalEditorProducts(design.scene, list ? [...list.placeable, ...list.placed] : [], t('editor.external.nameless'))],
        templates,
        customFurnitureEnabled: design.features?.customFurniture ?? false,
        curtainLayersEnabled: design.features?.curtainLayers ?? false,
        skirtingEnabled: design.features?.skirting ?? false,
        materialColorEnabled: design.features?.materialColor ?? false,
        designZonesEnabled: design.features?.designZones ?? false,
        designWallsEnabled: design.features?.designWalls ?? false,
        designOpeningsEnabled: design.features?.designOpenings ?? false,
        designWallOpeningsEnabled: design.features?.designWallOpenings ?? false,
        wallThicknessEnabled: design.features?.wallThickness ?? false,
        customStorageEnabled: design.features?.customStorage ?? false,
        wallTreatmentsEnabled: design.features?.wallTreatments ?? false,
        lightLinesEnabled: design.features?.lightLines ?? false,
        savedCamerasEnabled: design.features?.savedCameras ?? false,
        projectRendersEnabled: design.features?.projectRenders ?? false,
        electricalPlanEnabled: design.features?.electricalPlan ?? false,
        ceilingExposure: design.ceilingExposure ?? null,
        modularCatalog: modular?.catalog ?? null,
        ...(modular ? { modularVisibleProductIds: modular.visibleProductIds } : {}),
        modularEnabled: design.features?.modular ?? false,
        readOnly: outdatedDesign,
      });
      autosaveOff.current = false;
      outdated.current = outdatedDesign;
      setSaveError(outdatedDesign ? t('apiErrors.SCENE_CAPABILITY_REQUIRED') : null);
    };
  }, [t]);
  useEffect(() => {
    if (!design.data || !room.data || !externalReady || loaded) return;
    let active = true;
    prepareLoad(design.data, room.data)
      .then((apply) => {
        if (active) apply();
      })
      .catch((e) => {
        if (active) setLoadError(toErrorText(t, e));
      });
    return () => {
      active = false;
    };
  }, [design.data, room.data, loaded, externalReady, prepareLoad, t]);

  // GENEL-15: a version saved on another device: loaded when nothing is unsaved here, else the person chooses.
  const saveRef = useRef<(options: DesignSave) => Promise<{ message: string | null }>>(async () => ({ message: null }));
  const sync = useDesignSync({ designId, loaded: editable, readAt: design.dataUpdatedAt, saving: save.isPending, routeId: routeIdRef, prepareLoad, save: saveRef });
  const inConflict = sync.conflict !== null;

  // Task 59 (owner test 2026-11-10): the save-failed banner fades like the other notices. The one that carries the "reload" action
  // (outdated scene) stays, because the editor cannot recover without it; so does the conflict notice, which is not this banner.
  useEffect(() => {
    if (!saveError) return;
    if (saveError === t('apiErrors.SCENE_CAPABILITY_REQUIRED')) return;
    const timer = window.setTimeout(() => setSaveError(null), SAVE_ERROR_MS);
    return () => window.clearTimeout(timer);
  }, [saveError, t]);

  /**
   * Resolves to the error text shown, or null when it saved (61-H: the room form awaits this). `blocked` is true when
   * the server refused it with PLACEMENT_BLOCKED for an issue the panel shows (task 59: only the manual save paths open the issues panel then).
   */
  const runSave = async ({ autosave = false, noNavigate = false, overwrite }: DesignSave = {}): Promise<{ message: string | null; blocked: boolean }> => {
    if (roomSaveRuns(qc) && !(await roomSavesEnd(qc))) return { message: autosave ? null : t('editor.roomHeight.designSaveBusy'), blocked: false };
    const first = useEditorStore.getState();
    // Task 68 (G1): the store holds another design than the route (a switch is in progress): never save, never PUT.
    const notReady = () => ({ message: autosave ? null : t('editor.switch.notReady'), blocked: false });
    if (first.designId !== null && first.designId !== routeIdRef.current) return notReady();
    if (first.readOnly || !first.scene || !first.designId) return { message: t('common.error'), blocked: false };
    // A save bumps the design version: a same-key retry of a pending AI request would then meet VERSION_CONFLICT.
    if (first.aiPhase === 'pending') return { message: null, blocked: false };
    if (save.isPending || sending.current) return { message: t('editor.roomHeight.designSaveBusy'), blocked: false };
    // GENEL-15: nothing is sent while the person has not chosen; only the version they chose to replace may be.
    if (sync.isOpen() && overwrite === undefined) return { message: autosave ? null : t('editor.conflict'), blocked: false };
    // 61-H review 5: no autosave while a room save runs (its own design save comes first, through flushDesignSave).
    if (autosave && (first.roomSavePending || first.autosaveHold > 0)) return { message: null, blocked: false };
    // CV3 (merge): after a too-large save, autosave stays off until a manual save succeeds (a pending autosave timer
    // is not cleared from here: doSave is read by an effect through doSaveRef, so it must not write the timer ref).
    if (autosave && autosaveOff.current) return { message: null, blocked: false };
    // CV3-05a §5.1 (M6): never while dragging (a transient scene); a pending stepper chain is committed first.
    if (saveSkipped(first)) return { message: null, blocked: false };
    first.flushRunSteps();
    const s = useEditorStore.getState();
    if (saveSkipped(s) || !s.scene || !s.designId) return { message: null, blocked: false };
    if (s.designId !== routeIdRef.current) return notReady();
    if (outdated.current) {
      const message = t('apiErrors.SCENE_CAPABILITY_REQUIRED');
      setSaveError(message);
      return { message, blocked: false };
    }
    setSaveError(null);
    let message: string;
    const repair = createSaveRepairs();
    let ownSaveTaken = false;
    for (;;) {
      const sent = useEditorStore.getState();
      // Task 68 (G1/G2): repeated here because the loop continues after awaits; the request is made for the design the scene belongs to.
      if (!sent.scene || !sent.designId || sent.designId !== routeIdRef.current) return notReady();
      const startedFor = sent.designId;
      sending.current = true;
      try {
        const result = await save.mutateAsync({
          scene: sent.scene,
          baseVersion: overwrite ?? sent.version,
          name: sent.name,
          autosave,
          designId: startedFor,
        }).finally(() => {
          sending.current = false;
        });
        sent.markSaved(result.version, result.scene, { scene: sent.scene, name: sent.name }, startedFor);
        // MOD-3 §3.1: refresh the modular catalogue for the scene the server now holds (a new group's system, its revisions).
        void fetchModularCatalogueForScene(startedFor, result.scene).then((modular) => {
          if (modular && useEditorStore.getState().designId === startedFor) useEditorStore.getState().setModularCatalogue(modular);
        });
        autosaveOff.current = false;
        sync.noteUnanswered(null);
        sync.close();
        return { message: null, blocked: false };
      } catch (e) {
        // Task 68: the request was made for `startedFor`; if the store holds another design now, its refusal is none of B's business.
        if (useEditorStore.getState().designId !== startedFor) return { message: null, blocked: false };
        let blocked = false;
        // GENEL-15: no answer, or one from a proxy: the server may hold this save all the same (`takeOwnSave`).
        const answered = isApiError(e) && e.statusCode < 500;
        if (!answered) sync.noteUnanswered({ designId: startedFor, base: overwrite ?? sent.version, scene: sent.scene, name: sent.name });
        if (repair(e)) continue;
        if (isApiError(e) && e.code === 'VERSION_CONFLICT') {
          const held = (e.details as { currentVersion?: number | null } | undefined)?.currentVersion ?? null;
          // A room save of this editor rewrote the design while this save was on its way: with its answer the version is adopted. Go again from it.
          await roomSavesEnd(qc);
          if (overwrite === undefined && held !== null && held === useEditorStore.getState().version && held !== sent.version) continue;
          if (!ownSaveTaken && (await sync.takeOwnSave(startedFor, held))) {
            ownSaveTaken = true;
            if (useEditorStore.getState().dirty && overwrite === undefined) continue;
            sync.close();
            return { message: null, blocked: false };
          }
          if (useEditorStore.getState().designId !== startedFor || routeIdRef.current !== startedFor) return { message: null, blocked: false };
          // The conflict notice says it and offers the way out; the text is for the callers of a flush.
          sync.open();
          return { message: t('editor.conflict'), blocked: false };
        } else if (isApiError(e) && e.code === 'SCENE_CAPABILITY_REQUIRED') {
          outdated.current = true;
          message = t('apiErrors.SCENE_CAPABILITY_REQUIRED');
        }
        else if (isApiError(e) && (e.code === 'PAYLOAD_TOO_LARGE' || e.statusCode === 413)) {
          autosaveOff.current = true;
          message = t('apiErrors.PAYLOAD_TOO_LARGE');
        }
        else if (isApiError(e) && e.code === 'PLACEMENT_BLOCKED') {
          // The panel opens when it has something to show: a reason besides withdrawn products, or a BLOCK the editor finds itself.
          blocked = !onlyWithdrawn(e.details) || Boolean(useEditorStore.getState().validation?.issues.some((issue) => issue.severity === 'BLOCK'));
          // PRO-V1-8: a size changed on the project page may be the reason; the new rows make the issues panel show it.
          if (holdsExternalItems(sent.scene)) void external.refetch();
          message = t('editor.blockedSave', { reason: blockedSaveReason(t, e.details, placedProductName) ?? t('apiErrors.PLACEMENT_BLOCKED') });
        } else if (isApiError(e) && e.code === 'QUOTA_EXCEEDED') {
          // An idle save must not take the user away mid-edit: it shows the message and stops autosave (like a 413);
          // Kaydet and Ctrl+S still go to the plans page.
          if (autosave) {
            autosaveOff.current = true;
            message = t('apiErrors.QUOTA_EXCEEDED', { defaultValue: toErrorText(t, e) });
            setSaveError(message);
            return { message, blocked: false };
          }
          // The match apply (M9-4 P1c) saves with `noNavigate`: a refused quota is a plain failure there, never a trip to /plans.
          if (noNavigate) {
            message = t('apiErrors.QUOTA_EXCEEDED', { defaultValue: toErrorText(t, e) });
            setSaveError(message);
            return { message, blocked: false };
          }
          navigate('/plans', { state: { reason: 'quota' } });
          return { message: t('apiErrors.QUOTA_EXCEEDED', { defaultValue: toErrorText(t, e) }), blocked: false };
        } else message = toErrorText(t, e);
        setSaveError(message);
        return { message, blocked };
      }
    }
  };
  /** Autosave and the 61-H room form's flush: never opens a panel (the room form keeps `sheet === 'room'`). */
  const doSave = async (options?: DesignSave): Promise<string | null> => (await runSave(options)).message;
  /** Kaydet and Ctrl+S: a PLACEMENT_BLOCKED refusal also opens the issues panel (task 59). */
  const saveNow = async () => {
    const { blocked } = await runSave();
    // S1-02: not from presentation mode (Ctrl+S there saves; a panel would open behind the clean frame and show on exit).
    if (blocked && !useEditorStore.getState().readOnly && !useEditorStore.getState().presenting) useEditorStore.getState().openSheet('issues');
  };
  // Task 61-H: the room form saves the open design before a room PATCH (the latest doSave, through a ref).
  const doSaveRef = useRef(doSave);
  // Task 68: Ctrl+S goes through a ref too (its keydown effect has no deps, so it would keep the first render's design).
  const saveNowRef = useRef(saveNow);
  useEffect(() => {
    doSaveRef.current = doSave;
    saveNowRef.current = saveNow;
    saveRef.current = runSave;
  });
  useEffect(() => {
    useEditorStore.setState({ flushDesignSave: (options) => doSaveRef.current(options) });
    return () => useEditorStore.setState({ flushDesignSave: undefined });
  }, []);

  // Autosave after idle (FR-DSN-11); also warn on unload when dirty (NFR-REL-02).
  const dirty = useFrozenDuringRunDrag((s) => s.dirty);
  const lastChangeAt = useFrozenDuringRunDrag((s) => s.lastChangeAt);
  const aiPhase = useEditorStore((s) => s.aiPhase);
  const roomSavePending = useEditorStore((s) => s.roomSavePending);
  const autosaveHold = useEditorStore((s) => s.autosaveHold > 0);
  const timer = useRef<number | null>(null);
  useEffect(() => {
    if (timer.current) window.clearTimeout(timer.current);
    // Another save or a drag at that moment: it asks again, because no new edit may follow that would set the timer.
    const autosave = () => {
      if (sending.current || roomSaveRuns(qc) || useEditorStore.getState().dragging) timer.current = window.setTimeout(autosave, 1000);
      else void doSaveRef.current({ autosave: true });
    };
    if (!store.readOnly && !outdated.current && !autosaveOff.current && dirty && lastChangeAt && !roomSavePending && !autosaveHold && !inConflict && aiPhase !== 'pending')
      timer.current = window.setTimeout(autosave, AUTOSAVE_IDLE_MS);
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, lastChangeAt, roomSavePending, autosaveHold, inConflict, aiPhase]);
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (!useEditorStore.getState().readOnly && useEditorStore.getState().dirty)
        e.preventDefault();
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, []);

  // Keyboard: Delete, Ctrl+Z / Ctrl+Shift+Z / Ctrl+Y, R rotate, Ctrl+S save, Ctrl+D duplicate, Escape closes the open panel
  // (or, with no panel open, clears the selection).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => editorKeydown(event, () => saveNowRef.current());
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  // M9-4 P1c: the scan-to-editor matcher's proposal (inert unless VITE_ROOM_MATCH=1 and the server answers).
  useMatchProposal({
    roomId: room.data?.id,
    designId,
    editable,
    // P2/P3: a scan with no detected objects can still have an opening proposal or small items on surfaces (`surface[]`), which only the
    // proposal itself tells: any scanned room asks (a 404 MATCH_DISABLED or an empty proposal costs one request).
    hasScan: (room.data?.document.capturedObjects.length ?? 0) > 0 || room.data?.document.source === 'CAPTURE',
    save: async () => (await runSave({ noNavigate: true })).message,
  });

  // S7-04 (Işık-4): imperatively track scene signature for bake invalidation & undo-to-cached-bake.
  useBakeInvalidation(loaded);

  // S7-03 (Işık-3): hydrate cached lightmap bakes for the active design and clean up on unmount or design switch.
  useEffect(() => {
    if (!loaded || !designId) return;
    let active = true;
    void listDesignBakes(designId)
      .then((res) => {
        if (active) useBakeStore.getState().hydrate(res.bakes, res.limits);
      })
      .catch(() => {
        // Non-blocking: editor stays usable even if bakes list fails to load
      });
    return () => {
      active = false;
      useBakeStore.getState().reset();
    };
  }, [loaded, designId]);

  if (design.isError || room.isError || loadError)
    return (
      <div className="p-6">
        <Alert tone="danger">{loadError ?? t('common.error')}</Alert>
      </div>
    );
  if (!loaded) return <div className="p-6 text-ink-500">{t('common.loading')}</div>;
  return (
    <>
      <EditorShell
        saving={save.isPending}
        onSave={saveNow}
        saveError={saveError}
        placeNotice={chatPlacementNotice ?? placeNotice}
        spotsNotice={spotsAdded > 0 && liveSpots > 0 ? <DefaultSpotsNotice count={spotsAdded} onDismiss={dismissSpots} /> : null}
        conflictNotice={sync.conflict && <DesignConflictNotice conflict={sync.conflict} actions={sync.actions} />}
        onShare={() => setShareOpen(true)}
      />
      {shareOpen && (
        <ShareDialog
          designId={designId!}
          name={store.name}
          dirty={dirty}
          saving={save.isPending}
          onSave={saveNow}
          onClose={() => setShareOpen(false)}
          image
        />
      )}
      {!presenting && <BakeProgressHud />}
      {!presenting && <ToastViewport />}
    </>
  );
}
