import { EditorAnnouncements } from './capturedAccessibility';
import { CapturedObjectToolbar } from './CapturedObjectToolbar';
import { catalogCategoryForCaptureKey, effectiveAnchor, toCaptureKey } from '@keyif/scene-schema';
import { effectiveProduct } from '@keyif/scene-engine';
import { PlacementNotice } from './PlacementNotice';
import { SurfacePlacementUI } from './SurfacePlacementUI';
import { ArrowRight, Redo2, Save, Undo2 } from 'lucide-react';
import { lazy, type ReactNode, Suspense, useEffect, useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { formatPrice } from '../catalog/catalog.api';
import { Alert } from '../components/ui/Alert';
import { Chip } from '../components/ui/Chip';
import { cn } from '../lib/cn';
import { CameraMenu, ResetViewButton } from './chrome/CameraMenu';
import { EditorMenu } from './chrome/EditorMenu';
import { Fab, FLOAT_SHADOW, FloatPill } from './chrome/Fab';
import { ToolRail } from './chrome/ToolRail';
import { WalkthroughExit, WalkthroughOverlay } from './chrome/Walkthrough';
import { WalkthroughControls } from './chrome/WalkthroughControls';
import { useEditorStore } from './editor.store';
import { KitchenEstimateChip } from './KitchenEstimateChip';
import { useFrozenDuringRunDrag } from './useFrozenDuringRunDrag';
import { groupIssues, issueText } from './issues';
import { recessGuestIdsOf } from './recessSelectors';
import { FloorPlanView } from './FloorPlanView';
import { AiPreviewBanner, AiRuntime, AiSheet, AiStatusPill } from './sheets/AiSheet';
import { CatalogSheet } from './sheets/CatalogSheet';
import { KitchenSheet } from './KitchenSheet';
import { KitchenModuleSheet } from './KitchenModuleSheet';
import { KitchenAnnouncer } from './KitchenAnnouncer';
import { PickerBoundary } from './PickerBoundary';
import type { EquivalentReference } from './equivalents';
import { useStructureMovePersister } from './useStructureMovePersister';
import { useOpeningRemovePersister } from './useOpeningsPersist';
import { CostSheet, CostSummaryProvider, useShellCost } from './sheets/CostSheet';
import { RoomSheet, VariantSheet } from './sheets/StyleSheets';
import { Viewport } from './three/Viewport';

/** Bottom offset of the phone bottom row while it rides on a small sheet (the sheet's height already holds the safe area). */
const KitchenModulePicker = lazy(() => import('./KitchenModulePicker').then((m) => ({ default: m.KitchenModulePicker })));
const KitchenOptionPicker = lazy(() => import('./KitchenOptionPicker').then((m) => ({ default: m.KitchenOptionPicker })));

export const LIFTED_BOTTOM =
  'bottom-[max(0.75rem,env(safe-area-inset-bottom),calc(var(--editor-sheet-h,0px)+0.5rem))]';

export function EditorShell({
  saving = false,
  onSave = async () => {},
  saveError = null,
  placeNotice = null,
  spotsNotice = null,
  onShare,
  topBar,
}: {
  saving?: boolean;
  onSave?: () => Promise<void>;
  saveError?: string | null;
  placeNotice?: ReactNode;
  /** CV2-16c2: the one-time "default spots added · remove" notice. */
  spotsNotice?: ReactNode;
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
      if (event.key !== 'Escape' || document.pointerLockElement) return;
      const s = useEditorStore.getState();
      if (s.sheet === 'cost') s.openSheet(null);
      else if (s.cameraMode === 'WALKTHROUGH') s.exitWalkthrough();
    };
    window.addEventListener('keydown', key);
    return () => window.removeEventListener('keydown', key);
  }, [store.readOnly]);
  const cost = useShellCost();
  const validation = useEditorStore((s) => s.validation);
  // Stacked recess-overlap BLOCKs show once per host; the recess-aware copy applies only to guests that resolve a depth.
  const sceneItems = store.scene?.items;
  const recessGuestIds = recessGuestIdsOf(store.scene, store.products);
  const blocks = useMemo(
    () =>
      groupIssues(
        validation?.issues.filter((i) => i.severity === 'BLOCK') ?? [],
        (id) => sceneItems?.find((item) => item.id === id)?.parentItemId,
      ),
    [validation, sceneItems],
  );
  const warnings = validation?.issues.filter((i) => i.severity === 'WARNING') ?? [];
  const mode = store.cameraMode;
  const closeSheet = () => store.openSheet(null);
  // 60-A (B2): `--editor-sheet-h` is the open phone sheet's settled height (0 on md+, where this changes nothing).
  const sheetLifted = store.sheet !== null && store.sheetSnap === 'small';
  const walking = mode === 'WALKTHROUGH';
  const readOnly = store.readOnly;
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
          categorySlug: replacingProduct.categorySlug,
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
    <div className="fixed inset-0 overflow-hidden bg-ink-100" data-testid="editor">
      <SurfacePlacementUI />
      <EditorAnnouncements />
      {/* Viewport fills the screen; everything else floats above it. */}
      <div className="absolute inset-0">
        {mode === 'FLOOR_PLAN' ? <FloorPlanView /> : <Viewport />}
      </div>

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

      {/* Top-left: menu + save (Figma "TopLeft"). */}
      {topBar}
      {!readOnly && (
        <div className="absolute left-3 top-3 z-10 flex items-center gap-3 md:left-8 md:top-8">
          {!readOnly && !walking && <EditorMenu onShare={onShare} shareDisabled={store.aiPreview !== null} />}
          <FloatPill
            onClick={() => void onSave()}
            disabled={!dirty || saving || aiPhase === 'pending'}
            aria-describedby="editor-save-status"
          >
            <Save className="size-4" aria-hidden />
            {t('common.save')}
          </FloatPill>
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
          'pointer-events-none absolute right-3 z-10 flex flex-col items-end gap-1.5 md:right-8 md:flex-row-reverse md:items-center md:gap-2',
          readOnly ? 'top-20 md:top-20' : 'top-3 md:top-8',
        )}
      >
        <div
          className={cn(
            readOnly
              ? 'pointer-events-auto flex h-11 items-center rounded-full bg-ink-50 py-1 pl-3.5 pr-1'
              : 'pointer-events-auto flex h-11 items-center rounded-full bg-ink-50 py-1 pl-3.5 pr-1 md:h-12 md:pl-[18px] md:pr-1.5',
            FLOAT_SHADOW,
          )}
        >
          <button
            type="button"
            onClick={() => store.openSheet('cost')}
            className="flex items-center gap-2 pr-3 text-base font-semibold md:pr-5 md:text-lg"
            data-testid="running-total"
            aria-label={t('editor.grandTotal')}
          >
            {cost ? formatPrice(cost.total, cost.currency) : '—'}
          </button>
          <button
            type="button"
            onClick={() => store.openSheet('cost')}
            className="flex h-9 items-center gap-2 rounded-full bg-ink-950 px-4 text-sm font-semibold text-ink-50 hover:bg-ink-900 md:h-10 md:px-[18px]"
          >
            {t('editor.summary')}
            <ArrowRight className="size-4" aria-hidden />
          </button>
        </div>
        <KitchenEstimateChip />
      </div>

      {/* Notices: save errors, validation badges (FR-DSN-26), elevation wall switcher (FR-DSN-25). */}
      <div className="pointer-events-none absolute left-1/2 top-[68px] z-10 flex w-[min(92vw,640px)] -translate-x-1/2 flex-col items-center gap-1.5 md:top-24">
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
        {saveError && (
          <div className="pointer-events-auto w-full">
            <Alert tone="danger">
              {saveError}{' '}
              {(saveError === t('editor.conflict') || saveError === t('apiErrors.SCENE_CAPABILITY_REQUIRED')) && (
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
        {!readOnly &&
          mode !== 'FLOOR_PLAN' &&
          blocks.slice(0, 2).map((i, k) => (
            <p
              key={`b${k}`}
              className="rounded-full bg-danger-600 px-3 py-1 text-xs font-medium text-white shadow"
            >
              {issueText(t, i, recessGuestIds)}
            </p>
          ))}
        {!readOnly &&
          mode !== 'FLOOR_PLAN' &&
          warnings.slice(0, 2).map((i, k) => (
            <p
              key={`w${k}`}
              className="rounded-full bg-warning-800 px-3 py-1 text-xs font-medium text-white shadow"
            >
              {issueText(t, i, recessGuestIds)}
            </p>
          ))}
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
      {!readOnly && <AiRuntime />}
      {!readOnly && !walking && store.sheet === 'ai' && <AiSheet onClose={closeSheet} />}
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
      {!readOnly && !walking && store.sheet === 'kitchen' && store.customFurnitureEnabled && <KitchenSheet onClose={closeSheet} onSave={onSave} />}
      {!readOnly && !walking && store.kitchenModule && store.customFurnitureEnabled && <KitchenModuleSheet id={store.kitchenModule} />}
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
      {!readOnly && <KitchenAnnouncer />}
      {store.sheet === 'cost' && <CostSheet onClose={closeSheet} />}

      {/* Bottom row: view toggles · customize room · undo/redo — or just "exit tour" while walking. */}
      {walking ? (
        <>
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
          </div>
          <WalkthroughControls />
          <WalkthroughOverlay />
        </>
      ) : (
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
      )}
    </div>
    </CostSummaryProvider>
  );
}
