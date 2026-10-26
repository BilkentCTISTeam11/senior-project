import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { isApiError } from '../api/client';
import { Alert } from '../components/ui/Alert';
import { ToastViewport } from '../components/ui/Toast';
import { fetchProductsBatch, useDesign, useRoom, useSaveDesign } from './editor.api';
import { useEditorStore } from './editor.store';
import { EditorShell } from './EditorShell';
import { ShareDialog } from './share/ShareDialog';
import { editorProductIds } from './surfaceProducts';
import { usePlaceProduct } from './usePlaceProduct';
import { toErrorText } from '../lib/errorText';

const AUTOSAVE_IDLE_MS = 2 * 60 * 1000; // FR-DSN-11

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
  const loaded = useEditorStore((s) => s.designId === designId && s.scene !== null && !s.readOnly);
  const [shareOpen, setShareOpen] = useState(false);
  const { notice: placeNotice } = usePlaceProduct(designId, loaded);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Load: design + room + catalog snapshot for every product in the scene.
  useEffect(() => {
    if (!design.data || !room.data || loaded) return;
    let active = true;
    // Items, plus the surface and door/window products the scene refers to (46b, 50-A).
    const ids = editorProductIds(design.data.scene, room.data.document);
    fetchProductsBatch(ids)
      .then((products) => {
        if (!active) return;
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
      .catch((e) => {
        if (active) setLoadError(toErrorText(t, e));
      });
    return () => {
      active = false;
    };
  }, [design.data, room.data, loaded, t]);

  const doSave = async (autosave = false) => {
    const s = useEditorStore.getState();
    if (s.readOnly || !s.scene || !s.designId || save.isPending) return;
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
    if (!store.readOnly && dirty && lastChangeAt)
      timer.current = window.setTimeout(() => void doSave(true), AUTOSAVE_IDLE_MS);
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, lastChangeAt]);
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (!useEditorStore.getState().readOnly && useEditorStore.getState().dirty)
        e.preventDefault();
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, []);

  // Keyboard: Delete, Ctrl+Z / Ctrl+Shift+Z, R rotate, Ctrl+S save, Escape closes the open panel
  // (or, with no panel open, clears the selection).
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useEditorStore.getState();
      // Typing and menu navigation own their keys: no shortcut (Delete, R, Ctrl+Z…) fires from there.
      const target = e.target as HTMLElement | null;
      if (
        target?.tagName === 'INPUT' ||
        target?.closest('[role="menu"], select, textarea, [contenteditable="true"]')
      )
        return;
      if (s.readOnly || target?.closest('[role="dialog"][aria-modal="true"]')) return;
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
        s.selectedId &&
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
        onSave={doSave}
        saveError={saveError}
        placeNotice={placeNotice}
        onShare={() => setShareOpen(true)}
      />
      {shareOpen && (
        <ShareDialog
          designId={designId!}
          name={store.name}
          dirty={dirty}
          saving={save.isPending}
          onSave={doSave}
          onClose={() => setShareOpen(false)}
          image
        />
      )}
      <ToastViewport />
    </>
  );
}
