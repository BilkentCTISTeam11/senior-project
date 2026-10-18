import { EditorAnnouncements } from './capturedAccessibility';
import { catalogCategoryForCaptureKey, effectiveAnchor, toCaptureKey } from '@keyif/scene-schema';
import { CapturedObjectToolbar } from './CapturedObjectToolbar';
import { handleCapturedKey } from './capturedKeyboard';
import { ArrowRight, Redo2, Save, Undo2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { isApiError } from '../api/client';
import { formatPrice } from '../catalog/catalog.api';
import { Alert } from '../components/ui/Alert';
import { Chip } from '../components/ui/Chip';
import { cn } from '../lib/cn';
import { CameraMenu, ResetViewButton } from './chrome/CameraMenu';
import { EditorMenu } from './chrome/EditorMenu';
import { Fab, FLOAT_SHADOW, FloatPill } from './chrome/Fab';
import { ToolRail } from './chrome/ToolRail';
import { WalkthroughExit } from './chrome/Walkthrough';
import { WalkthroughControls } from './chrome/WalkthroughControls';
import { fetchProductsBatch, useDesign, useRoom, useSaveDesign } from './editor.api';
import { useEditorStore } from './editor.store';
import { useEditorDeepLink } from './useEditorDeepLink';
import { usePlaceProduct } from './usePlaceProduct';
import { issueText } from './issues';
import { FloorPlanView } from './FloorPlanView';
import { CatalogSheet } from './sheets/CatalogSheet';
import { CostSheet, useCostSummary } from './sheets/CostSheet';
import { RoomSheet, VariantSheet } from './sheets/StyleSheets';
import { Viewport } from './three/Viewport';
import { toErrorText } from '../lib/errorText';

const AUTOSAVE_IDLE_MS = 2 * 60 * 1000; // FR-DSN-11
const DECOR_CATEGORY = 'dekorasyon';

/**
 * Screens 10–13 — Design editor [FR-DSN-01…04, 10, 11, 15…18, 20, 22, 23, 25, 26 · FR-MOB-05].
 * Full-bleed viewport with floating chrome (Figma "Web Screens", IKEA-Kreativ style):
 * top-left menu + save · top-right running total + summary · right tool rail with panels ·
 * bottom-left Kamera menu (views and the tour) · reset view · bottom-right undo/redo.
 */
export function EditorPage() {
  const { t } = useTranslation();
  const { designId } = useParams();
  const navigate = useNavigate();
  const design = useDesign(designId);
  const room = useRoom(design.data?.roomId);
  const save = useSaveDesign(designId);
  const store = useEditorStore();
  const loaded = useEditorStore((s) => s.designId === designId && s.scene !== null);
  useEditorDeepLink(designId, loaded);
  const { notice: placeNotice } = usePlaceProduct(designId, loaded);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Load: design + room + catalog snapshot for every product in the scene.
  useEffect(() => {
    if (!design.data || !room.data || loaded) return;
    const ids = [...new Set(design.data.scene.items.map((i) => i.productId))];
    fetchProductsBatch(ids)
      .then((products) => {
        useEditorStore.getState().load({
          designId: design.data!.id,
          roomId: room.data!.id,
          name: design.data!.name,
          version: design.data!.version,
          room: room.data!.document,
          scene: design.data!.scene,
          products,
        });
      })
      .catch((e) => setLoadError(toErrorText(t, e)));
  }, [design.data, room.data, loaded, t]);

  const doSave = async (autosave = false) => {
    const s = useEditorStore.getState();
    if (!s.scene || !s.designId || save.isPending) return;
    setSaveError(null);
    try {
      const result = await save.mutateAsync({
        scene: s.scene,
        baseVersion: s.version,
        name: s.name,
        autosave,
      });
      s.markSaved(result.version);
    } catch (e) {
      if (isApiError(e) && e.code === 'VERSION_CONFLICT') setSaveError(t('editor.conflict'));
      else if (isApiError(e) && e.code === 'PLACEMENT_BLOCKED')
        setSaveError(t('editor.blockedSave', { reason: t('apiErrors.PLACEMENT_BLOCKED') }));
      else if (isApiError(e) && e.code === 'QUOTA_EXCEEDED')
        navigate('/plans', { state: { reason: 'quota' } });
      else setSaveError(toErrorText(t, e));
    }
  };

  // Autosave after idle (FR-DSN-11); also warn on unload when dirty (NFR-REL-02).
  const dirty = useEditorStore((s) => s.dirty);
  const lastChangeAt = useEditorStore((s) => s.lastChangeAt);
  const timer = useRef<number | null>(null);
  useEffect(() => {
    if (timer.current) window.clearTimeout(timer.current);
    if (dirty && lastChangeAt)
      timer.current = window.setTimeout(() => void doSave(true), AUTOSAVE_IDLE_MS);
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, lastChangeAt]);
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (useEditorStore.getState().dirty) e.preventDefault();
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, []);

  // Keyboard: Delete, Ctrl+Z / Ctrl+Shift+Z, R rotate, Ctrl+S save, Escape closes the open panel
  // (or, with no panel open, clears the selection).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useEditorStore.getState();
      if (s.dragging) {
        if (e.key === 'Escape' && s.dragPointerId !== null) {
          e.preventDefault();
          s.cancelDrag();
        }
        return;
      }
      // Typing and menu navigation own their keys: no shortcut (Delete, R, Ctrl+Z…) fires from there.
      const target = e.target as HTMLElement | null;
      if (
        target?.tagName === 'INPUT' ||
        target?.closest('[role="menu"], select, textarea, [contenteditable="true"]')
      )
        return;
      if (s.wallPick && e.key === 'Escape') {
        e.preventDefault();
        s.cancelWallPick();
        return;
      }
      if (s.cameraMode === 'WALKTHROUGH') {
        // Read-only tour: only Esc, and only when the pointer is not locked (the browser eats it then).
        // The cost summary is the one panel that can be open over the tour; it takes the first Escape.
        if (e.key === 'Escape' && !document.pointerLockElement) {
          if (s.sheet === 'cost') s.openSheet(null);
          else s.exitWalkthrough();
        }
        return;
      }
      if (handleCapturedKey(e)) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        if (e.shiftKey) s.redo();
        else s.undo();
      } else if ((e.key === 'Delete' || e.key === 'Backspace') && s.selectedId) {
        s.removeItem(s.selectedId);
      } else if (
        e.key.toLowerCase() === 'r' &&
        s.selectedId &&
        s.scene?.items.find((i) => i.id === s.selectedId)?.anchor !== 'WALL'
      ) {
        s.rotateItem(s.selectedId, (e.shiftKey ? -1 : 1) * (Math.PI / 12));
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void doSave();
      } else if (e.key === 'Escape' && s.sheet && !document.querySelector('[role="menu"]')) {
        // An open menu takes the Escape itself; the panel behind it stays.

        s.openSheet(null);
      } else if (
        e.key === 'Escape' &&
        !s.sheet &&
        (s.selectedId || s.selectedCapturedId) &&
        !document.querySelector('[role="menu"]')
      ) {
        // No panel to close: Escape lets go of the selected item instead.
        s.select(null);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cost = useCostSummary();
  const replacingCaptured =
    store.replaceTarget?.kind === 'captured'
      ? store.room?.capturedObjects.find((object) => object.id === store.replaceTarget?.id)
      : undefined;
  const replacingItem =
    store.replaceTarget?.kind === 'item'
      ? store.scene?.items.find((item) => item.id === store.replaceTarget?.id)
      : undefined;
  const validation = useEditorStore((s) => s.validation);
  const blocks = validation?.issues.filter((i) => i.severity === 'BLOCK') ?? [];
  const warnings = validation?.issues.filter((i) => i.severity === 'WARNING') ?? [];
  const mode = store.cameraMode;
  const closeSheet = () => store.openSheet(null);
  const walking = mode === 'WALKTHROUGH';

  if (design.isError || room.isError || loadError)
    return (
      <div className="p-6">
        <Alert tone="danger">{loadError ?? t('common.error')}</Alert>
      </div>
    );
  if (!loaded) return <div className="p-6 text-ink-500">{t('common.loading')}</div>;

  const status = save.isPending
    ? t('editor.saving')
    : dirty
      ? t('editor.unsaved')
      : t('editor.saved', { v: store.version });

  return (
    <div className="fixed inset-0 overflow-hidden bg-ink-100" data-testid="editor">
      <EditorAnnouncements />
      {/* Viewport fills the screen; everything else floats above it. */}
      <div className="absolute inset-0">
        {mode === 'FLOOR_PLAN' ? <FloorPlanView /> : <Viewport />}
      </div>

      {store.wallPick && (
        <div className="pointer-events-none absolute inset-x-3 top-20 z-20 flex justify-center md:top-24">
          <div className="pointer-events-none flex items-center gap-3 rounded-xl bg-ink-950/90 px-4 py-2 text-sm font-medium text-white shadow-lg">
            <span>{t('editor.pickWallPrompt')}</span>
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
      <div className="absolute left-3 top-3 z-10 flex items-center gap-3 md:left-8 md:top-8">
        {!walking && <EditorMenu />}
        <FloatPill
          onClick={() => void doSave()}
          disabled={!dirty || save.isPending}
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

      {/* Top-right: running total (FR-DSN-16 "remains visible during editing") + summary (Figma "TopRight"). */}
      <div
        className={cn(
          'absolute right-3 top-3 z-10 flex h-11 items-center rounded-full bg-ink-50 py-1 pl-3.5 pr-1 md:right-8 md:top-8 md:h-12 md:pl-[18px] md:pr-1.5',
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

      {/* Notices: save errors, validation badges (FR-DSN-26), elevation wall switcher (FR-DSN-25). */}
      <div className="pointer-events-none absolute left-1/2 top-[68px] z-10 flex w-[min(92vw,640px)] -translate-x-1/2 flex-col items-center gap-1.5 md:top-24">
        {placeNotice && <Alert tone="warning" className="pointer-events-auto w-full">{placeNotice}</Alert>}
        {saveError && (
          <div className="pointer-events-auto w-full">
            <Alert tone="danger">
              {saveError}{' '}
              {saveError === t('editor.conflict') && (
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
        {mode !== 'FLOOR_PLAN' &&
          blocks.slice(0, 2).map((i, k) => (
            <p
              key={`b${k}`}
              className="rounded-full bg-danger-600 px-3 py-1 text-xs font-medium text-white shadow"
            >
              {issueText(t, i)}
            </p>
          ))}
        {mode !== 'FLOOR_PLAN' &&
          warnings.slice(0, 2).map((i, k) => (
            <p
              key={`w${k}`}
              className="rounded-full bg-warning-600 px-3 py-1 text-xs font-medium text-white shadow"
            >
              {issueText(t, i)}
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
      {!walking && <CapturedObjectToolbar />}
      {!walking && <ToolRail />}
      {!walking && store.sheet === 'catalog' && (
        <CatalogSheet
          onClose={closeSheet}
          mode={store.replaceTarget ? 'replace' : 'add'}
          replaceTarget={store.replaceTarget ?? undefined}
          category={
            replacingCaptured
              ? catalogCategoryForCaptureKey(
                  toCaptureKey(
                    replacingCaptured.category,
                    undefined,
                    replacingCaptured.rawCategory,
                  ),
                )
              : undefined
          }
          anchorType={
            replacingCaptured ? effectiveAnchor(replacingCaptured) : replacingItem?.anchor
          }
        />
      )}
      {!walking && store.sheet === 'decor' && (
        <CatalogSheet onClose={closeSheet} title={t('editor.decor')} category={DECOR_CATEGORY} />
      )}
      {!walking &&
        (store.sheet === 'room' ||
          store.sheet === 'floor' ||
          store.sheet === 'wall' ||
          store.sheet === 'ceiling' ||
          store.sheet === 'openings' ||
          store.sheet === 'structures' ||
          store.sheet === 'lighting') && <RoomSheet tab={store.sheet} onClose={closeSheet} />}
      {!walking && store.sheet === 'variant' && <VariantSheet onClose={closeSheet} />}
      {store.sheet === 'cost' && <CostSheet onClose={closeSheet} />}

      {/* Bottom row: view toggles · customize room · undo/redo — or just "exit tour" while walking. */}
      {walking ? (
        <>
          <div className="pointer-events-none absolute inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-10 flex justify-center md:bottom-8">
            <WalkthroughExit />
          </div>
          <WalkthroughControls />
        </>
      ) : (
        <div
          data-testid="editor-bottom-row"
          className="pointer-events-none absolute inset-x-3 bottom-[max(0.75rem,env(safe-area-inset-bottom))] z-10 flex items-center justify-between gap-2 md:inset-x-8 md:bottom-8"
        >
          <div className="pointer-events-auto flex items-center gap-2 md:gap-3">
            <CameraMenu />
            <ResetViewButton />
          </div>
          <div className="pointer-events-auto flex items-center gap-2 md:gap-3">
            <Fab label={t('editor.undo')} onClick={store.undo} disabled={store.past.length === 0}>
              <Undo2 className="size-5" aria-hidden />
            </Fab>
            <Fab label={t('editor.redo')} onClick={store.redo} disabled={store.future.length === 0}>
              <Redo2 className="size-5" aria-hidden />
            </Fab>
          </div>
        </div>
      )}
    </div>
  );
}
