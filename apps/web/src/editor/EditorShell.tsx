import { EditorAnnouncements } from './capturedAccessibility';
import { CapturedObjectToolbar } from './CapturedObjectToolbar';
import { catalogCategoryForCaptureKey, effectiveAnchor, toCaptureKey } from '@keyif/scene-schema';
import { effectiveProduct } from '@keyif/scene-engine';
import { PendingPlacementsTray } from './PendingPlacementsTray';
import { PlacementChooser } from './PlacementChooser';
import { PlacementNotice } from './PlacementNotice';
import { SurfacePlacementUI } from './SurfacePlacementUI';
import { ArrowRight, Redo2, Save, Undo2 } from 'lucide-react';
import { lazy, type ReactNode, Suspense, useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { formatPrice } from '../catalog/catalog.api';
import { Alert } from '../components/ui/Alert';
import { Chip } from '../components/ui/Chip';
import { cn } from '../lib/cn';
import { CameraMenu, ResetViewButton } from './chrome/CameraMenu';
import { EditorMenu } from './chrome/EditorMenu';
import { Fab, FLOAT_SHADOW, FloatPill } from './chrome/Fab';
import { ToolRail } from './chrome/ToolRail';
import { WalkthroughDayNightToggle, WalkthroughExit, WalkthroughOverlay } from './chrome/Walkthrough';
import { WalkthroughControls } from './chrome/WalkthroughControls';
import { useEditorStore } from './editor.store';
import { KitchenEstimateChip } from './KitchenEstimateChip';
import { useFrozenDuringRunDrag } from './useFrozenDuringRunDrag';
import { IssuePills, IssuesStatusButton, useIssueNoticeClock } from './IssueNotices';
import { IssuesSheet } from './sheets/IssuesSheet';
import { CameraLensSheet } from './chrome/CameraLensSheet';
import { GuestListSheet } from './sheets/GuestListSheet';
import { withExternal } from './external/externalCost';
import { ExternalInfoSheet } from './external/ExternalInfo';
import { MatchSheet } from './sheets/MatchSheet';
import { MatchBanner } from './match/MatchBanner';
import { MatchEntryChip } from './match/MatchEntryChip';
import { FloorPlanView } from './FloorPlanView';
import { AiPreviewBanner, AiRuntime, AiStatusPill } from './sheets/AiSheet';
import { AiPanel } from './ai-panel/AiPanel';
import { CatalogSheet } from './sheets/CatalogSheet';
import { KitchenSheet } from './KitchenSheet';
import { CustomDesignHub } from './CustomDesignHub';
import { WallToolSheet } from './wallTool/WallToolSheet';
import { WallEstimateChip } from './wallTool/WallEstimate';
import { StorageSheet } from './StorageSheet';
import { ModuleSheet } from './StorageModuleSheet';
import { KitchenAnnouncer } from './KitchenAnnouncer';
import { StorageLifecycle } from './StorageLifecycle';
import { PickerBoundary } from './PickerBoundary';
import type { EquivalentReference } from './equivalents';
import { useStructureMovePersister } from './useStructureMovePersister';
import { useOpeningRemovePersister } from './useOpeningsPersist';
import { CostSheet, CostSummaryProvider, useShellCost } from './sheets/CostSheet';
import { ModularSheet } from './sheets/ModularSheet';
import { RoomSheet, VariantSheet } from './sheets/StyleSheets';
import { TableZoneLoader } from './TableZoneLoader';
import { Viewport } from './three/Viewport';
import { CatalogueModelDiagnostics } from './three/catalogueModelDiagnostics';
import { designZonesEditEnabled } from './designZones/designZonesGate';
import { DesignZonesPanel } from './designZones/DesignZonesPanel';
import { designWallsEditEnabled } from './designWalls/designWallsGate';
import { DesignWallsPanel } from './designWalls/DesignWallsPanel';
import { JoineryHintText } from './designWalls/JoineryHintText';
import { PlacementHintText } from './PlacementHintText';
import { RenderHost, RenderWalkButton } from './render/RenderEntry';
import { designOpeningsEditEnabled } from './designOpenings/designOpeningsGate';
import { ElectricalSheet } from './electrical/ElectricalSheet';
import { DesignOpeningsPanel } from './designOpenings/DesignOpeningsPanel';
import { PresentationExit } from './chrome/PresentationExit';
import { presentationEnterKey, presentationKeydown } from './presentationKeys';
import { BakeStaleBanner } from './bake/BakeStaleBanner';

/** Bottom offset of the phone bottom row while it rides on a small sheet (the sheet's height already holds the safe area). */
const KitchenModulePicker = lazy(() => import('./KitchenModulePicker').then((m) => ({ default: m.KitchenModulePicker })));
const KitchenOptionPicker = lazy(() => import('./KitchenOptionPicker').then((m) => ({ default: m.KitchenOptionPicker })));

export const LIFTED_BOTTOM =
  'bottom-[max(0.75rem,env(safe-area-inset-bottom),calc(var(--editor-sheet-h,0px)+0.5rem))]';

/** A new request (another system, another group) remounts the sheet and its draft. */
const modularSheetKey = (request: NonNullable<ReturnType<typeof useEditorStore.getState>['modularSheet']>): string =>
  request.mode === 'reconfigure' ? `reconfigure:${request.compositionId}` : `new:${request.systemSlug ?? request.draft?.s ?? ''}`;

export function EditorShell({
  saving = false,
  onSave = async () => {},
  saveError = null,
  placeNotice = null,
  spotsNotice = null,
  conflictNotice = null,
  onShare,
  topBar,
}: {
  saving?: boolean;
  onSave?: () => Promise<void>;
  saveError?: string | null;
  placeNotice?: ReactNode;
  /** CV2-16c2: the one-time "default spots added · remove" notice. */
  spotsNotice?: ReactNode;
  /** GENEL-15: the design was saved elsewhere; stays until the person chooses. */
  conflictNotice?: ReactNode;
  onShare?: () => void;
  topBar?: ReactNode;
}) {
  const { t } = useTranslation();
  // CV3-05a3 phone test: held while a run drag writes the scene every frame (a shell render re-measures the canvas).
  const store = useFrozenDuringRunDrag((s) => s);
  const dirty = store.dirty;
  // 53-A: saves a column/interior wall dragged in 3D, and says why when it can't.
  const structureMoveError = useStructureMovePersister();
  // 58-C: the shell toolbar's "Kaldır" / Delete on a door or window, and why a toolbar room change failed.
  const shellActionError = useOpeningRemovePersister();
  useEffect(() => {
    if (!store.readOnly) return;
    const key = (event: KeyboardEvent) => {
      // S1-02 §4: the viewer's presentation keys (Esc / P leave, P enters from a 3D view), as on the editor page.
      if (presentationKeydown(event)) return;
      const inMenu = event.target instanceof HTMLElement && event.target.closest('[role="menu"], [role="dialog"]');
      if (!inMenu && presentationEnterKey(event)) return;
      if (event.key !== 'Escape' || document.pointerLockElement) return;
      const s = useEditorStore.getState();
      if (s.sheet === 'cost') s.openSheet(null);
      else if (s.cameraMode === 'WALKTHROUGH') s.exitWalkthrough();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [store.readOnly]);
  // S1-02: presentation mode is view state of this editor; it never outlives it (the store is global).
  useEffect(() => () => useEditorStore.getState().exitPresentation(), []);
  const presenting = store.presenting;
  const cost = useShellCost();
  // Task 59: issue pills and markers show while an issue is fresh (8 s); the status button and panel list them all.
  useIssueNoticeClock();
  const mode = store.cameraMode;
  const closeSheet = () => store.openSheet(null);
  // 60-A (B2): `--editor-sheet-h` is the open phone sheet's settled height (0 on md+, where this changes nothing).
  const sheetLifted = store.sheet !== null && store.sheetSnap === 'small';
  const walking = mode === 'WALKTHROUGH';
  const readOnly = store.readOnly;
  // MOD-3 §3.4: the configurator sheet exists only with the flag on (a hidden entry never opens it).
  const modularOpen = !readOnly && store.modularEnabled && store.modularSheet !== null;
  const replacingCaptured =
    store.replaceTarget?.kind === 'captured'
      ? store.room?.capturedObjects.find((object) => object.id === store.replaceTarget?.id)
      : undefined;
  const replacingItem =
    store.replaceTarget?.kind === 'item'
      ? store.scene?.items.find((item) => item.id === store.replaceTarget?.id)
      : undefined;

  // 60-E: what "Değiştir" ranks equivalents against — the placed product, or the captured object's box in its branch.
  const replacingProduct = replacingItem ? effectiveProduct(replacingItem, store.products[replacingItem.productId]) : undefined;
  const replaceReference: EquivalentReference | undefined = replacingCaptured
    ? {
        categorySlug: catalogCategoryForCaptureKey(
          toCaptureKey(replacingCaptured.category, undefined, replacingCaptured.rawCategory),
        ),
        width: replacingCaptured.width,
        depth: replacingCaptured.depth,
        height: replacingCaptured.height,
      }
    : replacingProduct
      ? {
          // PRO-V1-8: an off-platform product's category only picks its overlap rules; it opens on the whole catalogue, not on equivalents.
          categorySlug: replacingProduct.external ? undefined : replacingProduct.categorySlug,
          width: replacingProduct.width,
          depth: replacingProduct.depth,
          height: replacingProduct.height,
          price: replacingProduct.price,
          anchorType: replacingProduct.anchorType,
        }
      : undefined;

  const aiPhase = store.aiPhase;
  const aiLocked = aiPhase !== 'idle';
  const status = aiPhase === 'pending'
    ? t('editor.ai.waiting')
    : saving
    ? t('editor.saving')
    : dirty
      ? t('editor.unsaved')
      : t('editor.saved', { v: store.version });

  return (
    <CostSummaryProvider value={cost}>
    <div className="fixed inset-0 overflow-hidden bg-ink-100 outline-none" tabIndex={-1} data-testid="editor">
      <SurfacePlacementUI />
      {!readOnly && <PlacementChooser />}
      <EditorAnnouncements />
      {/* Viewport fills the screen; everything else floats above it. */}
      <div className="absolute inset-0">
        {/* MOD-3 §3.4: the configurator canvas must hold the only WebGL context, so the Viewport is not mounted while it is open. */}
        {mode === 'FLOOR_PLAN' ? <FloorPlanView /> : modularOpen ? null : <Viewport />}
        {mode !== 'FLOOR_PLAN' && !modularOpen && <CatalogueModelDiagnostics />}
      </div>
      {/* Renderless runtime and live regions stay mounted in presentation mode (S1-02 §3): unmounting AiRuntime unbinds the AI
          query client; the announcers keep speaking (their visible notices hide themselves). */}
      {!readOnly && <AiRuntime />}
      {!readOnly && <KitchenAnnouncer />}
      <StorageLifecycle />
      <TableZoneLoader />
      {/* S1-02 (P2): the one control of presentation mode. */}
      {presenting && <PresentationExit />}

      {/* S1-02 §3: every piece of visible editor chrome, removed from the DOM in presentation mode. */}
      {!presenting && (
      <>

      {/* S7-04 (Işık-4): stale lightmap banner ("Işık güncel değil · Yeniden pişir"), hidden in presentation/walkthrough/modular/readOnly/AI lock. */}
      {!readOnly && !walking && !modularOpen && !aiLocked && <BakeStaleBanner />}
      {shellActionError && !structureMoveError && (
        <div className="pointer-events-none absolute inset-x-3 top-20 z-20 flex justify-center md:top-24">
          <div role="alert" className="rounded-xl bg-danger-600 px-4 py-2 text-sm font-medium text-white shadow-lg">
            {shellActionError}
          </div>
        </div>
      )}
      {structureMoveError && (
        <div className="pointer-events-none absolute inset-x-3 top-20 z-20 flex justify-center md:top-24">
          <div role="alert" className="rounded-xl bg-danger-600 px-4 py-2 text-sm font-medium text-white shadow-lg">
            {structureMoveError}
          </div>
        </div>
      )}
      {store.wallPick && (
        <div className="pointer-events-none absolute inset-x-3 top-20 z-20 flex justify-center md:top-24">
          <div className="pointer-events-none flex items-center gap-3 rounded-xl bg-ink-950/90 px-4 py-2 text-sm font-medium text-white shadow-lg">
            <span>
              {t(
                store.openingPickFailed === 'column'
                  ? 'editor.pickWallNotColumn'
                  : store.openingPickFailed === 'hanging'
                    ? 'editor.pickWallNotHanging'
                    : store.wallPickPurpose.kind === 'opening'
                    ? 'editor.pickWallForOpeningPrompt'
                    : 'editor.pickWallPrompt',
              )}
            </span>
            <button
              type="button"
              onClick={store.cancelWallPick}
              className="pointer-events-auto rounded-lg bg-white px-3 py-2 text-ink-950"
            >
              {t('common.cancel')}
            </button>
          </div>
        </div>
      )}

      {/* Top bar: top-left (menu + save) and top-right (running total + estimate chips). */}
      {/* From md up, edit mode shares one single-row flex bar so chips never collide with save status, ToolRail (top-[104px]), or Sheet (top-[104px]). */}
      {topBar}
      <div
        className={cn(
          readOnly
            ? 'contents'
            : 'pointer-events-none max-md:contents md:absolute md:inset-x-8 md:top-8 md:z-10 md:flex md:items-center md:justify-between md:gap-4',
        )}
      >
        {!readOnly && (
          <div className="pointer-events-auto max-md:absolute max-md:left-3 max-md:top-3 max-md:z-10 flex shrink-0 items-center gap-2 md:gap-3">
            {!readOnly && !walking && <EditorMenu onShare={onShare} shareDisabled={store.aiPreview !== null} />}
            {/* Task 59 (Q1): on a phone Kaydet is an icon (a dot marks unsaved changes) so the status button fits. */}
            <FloatPill
              onClick={() => void onSave()}
              disabled={!dirty || saving || aiPhase === 'pending'}
              aria-label={t('common.save')}
              aria-describedby="editor-save-status"
              data-testid="save-button"
              className="relative w-11 justify-center px-0 md:w-auto md:justify-start md:pl-[18px] md:pr-5"
            >
              <Save className="size-4" aria-hidden />
              <span className="hidden md:inline">{t('common.save')}</span>
              {dirty && (
                <span
                  aria-hidden
                  data-testid="save-dirty-dot"
                  className="absolute right-2 top-2 size-2 rounded-full bg-accent-600 ring-2 ring-ink-50 md:hidden"
                />
              )}
            </FloatPill>
            <IssuesStatusButton />
            <span
              id="editor-save-status"
              className="hidden text-xs text-ink-700 md:inline"
              aria-live="polite"
            >
              {status}
            </span>
          </div>
        )}

        {/* Top-right: running total (FR-DSN-16 "remains visible during editing") + summary (Figma "TopRight"). */}
        {/* CV3-05a5d: the estimate chip rides with the pill (below it on a phone, to its left from md up, clear of the sheets). */}
        <div
          className={cn(
            'pointer-events-none flex flex-col items-end gap-1.5 md:flex-row-reverse md:flex-nowrap md:items-center md:gap-2',
            readOnly
              ? 'absolute right-3 top-20 z-10 md:right-8 md:top-20'
              : // Task 59: below md the menu, Kaydet and the status button take 160 px from the left.
                'max-md:absolute max-md:right-3 max-md:top-3 max-md:z-10 max-md:max-w-[calc(100%-188px)] md:min-w-0 md:flex-1',
          )}
        >
          <div
            className={cn(
              readOnly
                ? 'pointer-events-auto flex h-11 shrink-0 items-center rounded-full bg-ink-50 py-1 pl-3.5 pr-1'
                : 'pointer-events-auto flex h-11 min-w-0 max-w-full shrink-0 items-center rounded-full bg-ink-50 py-1 pl-3.5 pr-1 md:h-12 md:max-w-none md:pl-[18px] md:pr-1.5',
              FLOAT_SHADOW,
            )}
          >
            <button
              type="button"
              onClick={() => store.openSheet('cost')}
              className="flex min-w-0 items-center gap-2 pr-2 text-base font-semibold md:pr-5 md:text-lg"
              data-testid="running-total"
              aria-label={
                cost
                  ? t('editor.grandTotalValue', { price: formatPrice(withExternal(cost.total, cost.external), cost.currency) })
                  : t('editor.grandTotal')
              }
            >
              <span className="truncate">{cost ? formatPrice(withExternal(cost.total, cost.external), cost.currency) : '—'}</span>
            </button>
            {/* Task 59 (Q1): an icon on a phone, the "Özet" pill from md up. */}
            <button
              type="button"
              onClick={() => store.openSheet('cost')}
              aria-label={t('editor.summary')}
              data-testid="summary-button"
              className="flex size-9 shrink-0 items-center justify-center gap-2 rounded-full bg-ink-950 text-sm font-semibold text-ink-50 hover:bg-ink-900 md:h-10 md:w-auto md:px-[18px]"
            >
              <span className="hidden md:inline">{t('editor.summary')}</span>
              <ArrowRight className="size-4" aria-hidden />
            </button>
          </div>
          <div className="pointer-events-none max-md:contents md:-my-2 md:flex md:min-w-0 md:max-w-full md:flex-row-reverse md:flex-nowrap md:items-center md:gap-2 md:overflow-x-auto md:px-1 md:py-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
            <KitchenEstimateChip />
            {/* CV3-09j: the storage family's own chip, same rules, beside the kitchen one. */}
            <KitchenEstimateChip family="storage" />
            {/* CV3-10-3: the wall treatments' chip, same rules. */}
            {store.customFurnitureEnabled && !readOnly && <WallEstimateChip />}
          </div>
        </div>
      </div>

      {/* Notices: save errors, validation badges (FR-DSN-26), elevation wall switcher (FR-DSN-25). */}
      {/* M9-5 W2: the match banner, chip and unsaved line stay clear of the tool rail below md (they leave 60 px on the right), so their tap targets are never under a floating button. */}
      {/* GENEL-15: a full-height phone sheet would hide the conflict notice, so the column lies above an open sheet then (its close button stays free). */}
      <div className={cn('pointer-events-none absolute left-1/2 top-[68px] flex w-[min(92vw,640px)] -translate-x-1/2 flex-col items-center gap-1.5 md:top-24', conflictNotice && store.sheet ? 'z-[35]' : 'z-10')}>
        {conflictNotice}
        <PlacementNotice />
        {placeNotice && (
          <Alert tone="warning" className="pointer-events-auto w-full">
            {placeNotice}
          </Alert>
        )}
        {spotsNotice && (
          <Alert tone="info" className="pointer-events-auto w-full">
            {spotsNotice}
          </Alert>
        )}
        <MatchBanner />
        <MatchEntryChip />
        {saveError && (
          <div className="pointer-events-auto w-full">
            <Alert tone="danger">
              {saveError}{' '}
              {saveError === t('apiErrors.SCENE_CAPABILITY_REQUIRED') && (
                <button
                  type="button"
                  className="underline"
                  onClick={() => window.location.reload()}
                >
                  {t('editor.reload')}
                </button>
              )}
            </Alert>
          </div>
        )}
        {/* Task 59: fresh issues only; each fades after 8 s (hover/focus pauses). Save and room errors above stay. */}
        {!readOnly && mode !== 'FLOOR_PLAN' && <IssuePills />}
        {mode === 'ELEVATION' && store.room && (
          <div className="pointer-events-auto flex flex-wrap justify-center gap-1.5">
            {store.room.floorPolygon.map((_, i) => (
              <Chip
                key={i}
                active={store.elevationWall === i}
                onClick={() => {
                  // Choosing the wall the camera is already aimed at brings it back to that view.
                  if (store.elevationWall === i) store.requestCamera('reset');
                  else store.setElevationWall(i);
                }}
              >
                {t('editor.wallN', { n: i + 1 })}
              </Chip>
            ))}
          </div>
        )}
      </div>

      {/* Right edge: tool rail; its panels open to the left (Figma "ToolRail" + "CatalogPanel"). */}
      {/* Walkthrough is view-only: the rail and every editing panel are hidden, state is kept. */}
      {!readOnly && !walking && <CapturedObjectToolbar />}
      {!readOnly && !walking && <ToolRail />}
      {!readOnly && !walking && store.sheet === 'ai' && <AiPanel onClose={closeSheet} />}
      {!readOnly && !walking && store.sheet !== 'ai' && <AiStatusPill />}
      {!readOnly && !walking && <AiPreviewBanner />}
      {!readOnly && !walking && store.sheet === 'catalog' && (
        <CatalogSheet
          key={store.catalogSession}
          onClose={closeSheet}
          branch={
            replacingCaptured
              ? catalogCategoryForCaptureKey(
                  toCaptureKey(
                    replacingCaptured.category,
                    undefined,
                    replacingCaptured.rawCategory,
                  ),
                )
              : (store.catalogBranch ?? undefined)
          }
          mode={store.replaceTarget ? 'replace' : 'add'}
          replaceTarget={store.replaceTarget ?? undefined}
          allowsAnchor={
            replacingCaptured ? effectiveAnchor(replacingCaptured) : replacingItem?.anchor
          }
          reference={replaceReference}
          {...(store.layerTarget && store.layerTarget.session === store.catalogSession ? { layer: { railId: store.layerTarget.railId, layer: store.layerTarget.layer } } : {})}
          hostFilter={
            store.replaceTarget
              ? replacingItem?.anchor === 'SURFACE'
                ? replacingItem.parentItemId
                : undefined
              : (store.addOnTopHostId ?? undefined)
          }
        />
      )}
      {!readOnly &&
        !walking &&
        (store.sheet === 'room' ||
          store.sheet === 'floor' ||
          store.sheet === 'wall' ||
          store.sheet === 'openings' ||
          store.sheet === 'structures' ||
          store.sheet === 'lighting') && <RoomSheet tab={store.sheet} onClose={closeSheet} />}
      {!readOnly && !walking && store.sheet === 'variant' && <VariantSheet onClose={closeSheet} />}
      {/* CV3-09h: the storage tool runs on the kitchen sheet's shell (`sheet === 'kitchen'` with `storageTool`); the hub is its own sheet. */}
      {!readOnly && !walking && store.sheet === 'customDesign' && store.customFurnitureEnabled && <CustomDesignHub onClose={closeSheet} />}
      {/* CV3-10-3: the wall panel tool (Lambri, Duvar paneli), from the hub's wall cards. */}
      {!readOnly && !walking && store.sheet === 'wallTool' && store.customFurnitureEnabled && store.wallTreatmentsEnabled && store.designWallsEnabled && <WallToolSheet onClose={closeSheet} />}
      {!readOnly && !walking && store.sheet === 'kitchen' && store.customFurnitureEnabled && store.storageTool && store.customStorageEnabled && (
        <StorageSheet onClose={closeSheet} onSave={onSave} />
      )}
      {!readOnly && !walking && store.sheet === 'kitchen' && store.customFurnitureEnabled && !(store.storageTool && store.customStorageEnabled) && (
        <KitchenSheet onClose={closeSheet} onSave={onSave} />
      )}
      {!readOnly && !walking && store.kitchenModule && store.customFurnitureEnabled && <ModuleSheet id={store.kitchenModule} />}
      {!readOnly && !walking && store.kitchenPicker && store.customFurnitureEnabled && (
        <PickerBoundary key={`${store.kitchenPicker.kind}:${store.kitchenPicker.scope}:${store.kitchenPicker.moduleId ?? store.kitchenPicker.runId ?? ''}`}>
          <Suspense fallback={null}>
            <KitchenOptionPicker target={store.kitchenPicker} />
          </Suspense>
        </PickerBoundary>
      )}
      {!readOnly && !walking && store.kitchenModulePicker && store.customFurnitureEnabled && (
        <PickerBoundary>
          <Suspense fallback={null}>
            <KitchenModulePicker />
          </Suspense>
        </PickerBoundary>
      )}
      {store.sheet === 'cost' && <CostSheet onClose={closeSheet} />}
      {!readOnly && !walking && store.sheet === 'externalInfo' && <ExternalInfoSheet onClose={closeSheet} />}
      {!readOnly && !walking && store.sheet === 'issues' && <IssuesSheet onClose={closeSheet} />}
      {!readOnly && !walking && store.sheet === 'cameraLens' && <CameraLensSheet onClose={closeSheet} />}
      {!readOnly && !walking && store.electricalPlanEnabled && store.sheet === 'electrical' && <ElectricalSheet onClose={closeSheet} />}
      {!readOnly && !walking && store.sheet === 'guests' && <GuestListSheet onClose={closeSheet} />}
      {/* LV-8e-3: the zone panel (flag default off: nothing is mounted). */}
      {!walking && designZonesEditEnabled() && <DesignZonesPanel />}
      {/* LV-8f-2/3: the wall panel (its own flag, default off: nothing is mounted). */}
      {!walking && designWallsEditEnabled() && <DesignWallsPanel />}
      {/* LV-8g-2: the skylight panel (its own flag, default off: nothing is mounted). */}
      {!walking && designOpeningsEditEnabled() && <DesignOpeningsPanel />}
      {/* LV-8f: the held-by-joinery hint (nothing unless a move was held). */}
      <JoineryHintText />
      {!readOnly && !walking && store.sheet === 'match' && <MatchSheet onClose={closeSheet} />}
      {/* LV-8h §10: stepped / blocked at a raised edge (nothing unless a floor drag hit one). */}
      <PlacementHintText />
      {modularOpen && store.modularSheet && <ModularSheet key={modularSheetKey(store.modularSheet)} request={store.modularSheet} />}

      {/* Bottom row: view toggles · customize room · undo/redo — or just "exit tour" while walking. */}
      {walking ? (
        <>
          <WalkthroughDayNightToggle />
          <div
            className={cn(
              'pointer-events-none absolute inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-10 flex md:bottom-8',
              readOnly ? 'justify-between gap-2' : 'justify-center',
            )}
          >
            {readOnly && (
              <div className="pointer-events-auto flex items-center gap-2">
                <CameraMenu />
                <ResetViewButton />
              </div>
            )}
            <WalkthroughExit />
            {import.meta.env.VITE_RENDER === 'true' && !readOnly && <RenderWalkButton />}
          </div>
          <WalkthroughControls />
          <WalkthroughOverlay />
        </>
      ) : (
        <>
          {!readOnly && (
            // M9-1f part 2: the tray rides just above the bottom row (and above a small phone sheet), clear of the phone tool rail.
            <div
              className={cn(
                'pointer-events-none absolute inset-x-3 z-10 flex justify-center md:inset-x-8',
                sheetLifted
                  ? 'bottom-[max(4.25rem,env(safe-area-inset-bottom),calc(var(--editor-sheet-h,0px)+4rem))] md:bottom-28'
                  : 'bottom-[calc(max(0.75rem,env(safe-area-inset-bottom))+3.5rem)] md:bottom-28',
              )}
            >
              <PendingPlacementsTray className="w-full max-w-xl" />
            </div>
          )}
          <div
            data-testid="editor-bottom-row"
            className={cn(
              'pointer-events-none absolute inset-x-3 z-10 flex items-center justify-between gap-2 md:inset-x-8 md:bottom-8',
              // B2: over a small phone sheet the row rides on top of it, so undo stays one tap away after a pick.
              sheetLifted ? LIFTED_BOTTOM : 'bottom-[max(0.75rem,env(safe-area-inset-bottom))]',
            )}
          >
            <div className="pointer-events-auto flex items-center gap-2 md:gap-3">
              <CameraMenu />
              <ResetViewButton />
            </div>
            {!readOnly && (
              <div className="pointer-events-auto flex items-center gap-2 md:gap-3">
                <Fab label={t('editor.undo')} onClick={store.undo} disabled={store.past.length === 0 || aiLocked}>
                  <Undo2 className="size-5" aria-hidden />
                </Fab>
                <Fab
                  label={t('editor.redo')}
                  onClick={store.redo}
                  disabled={store.future.length === 0 || aiLocked}
                >
                  <Redo2 className="size-5" aria-hidden />
                </Fab>
              </div>
            )}
          </div>
        </>
      )}
      </>
      )}
      {/* LV-8i: the full-screen render view (flag VITE_RENDER; a build without it drops this and the lazy chunks behind it). */}
      {import.meta.env.VITE_RENDER === 'true' && <RenderHost />}
    </div>
    </CostSummaryProvider>
  );
}
