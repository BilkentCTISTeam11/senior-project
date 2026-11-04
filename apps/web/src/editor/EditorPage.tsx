import { editorKeydown } from './editorShortcuts';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { isApiError } from '../api/client';
import { Alert } from '../components/ui/Alert';
import { ToastViewport } from '../components/ui/Toast';
import { fetchProductsBatch, useDesign, useRoom, useSaveDesign } from './editor.api';
import { useEditorStore } from './editor.store';
import { blockedSaveReason } from './issues';
import { EditorShell } from './EditorShell';
import { ShareDialog } from './share/ShareDialog';
import { editorProductIds } from './surfaceProducts';
import { useEditorDeepLink } from './useEditorDeepLink';
import { useEditorIntents } from './usePlaceProduct';
import { DefaultSpotsNotice, useDefaultSpotCount } from './defaultSpotsUi';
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
  useEditorDeepLink(designId, loaded);
  const [shareOpen, setShareOpen] = useState(false);
  const { notice: placeNotice, spotsAdded, dismissSpots, limit: placementLimit } = useEditorIntents(designId, loaded);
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

  /** Resolves to the error text shown, or null when it saved (61-H: the room form awaits this). */
  const doSave = async (autosave = false): Promise<string | null> => {
    const s = useEditorStore.getState();
    if (s.readOnly || !s.scene || !s.designId) return t('common.error');
    if (save.isPending) return t('editor.roomHeight.designSaveBusy');
    // 61-H review 5: no autosave while a room save runs (its own design save comes first, through flushDesignSave).
    if (autosave && s.roomSavePending) return null;
    setSaveError(null);
    let message: string;
    try {
      const result = await save.mutateAsync({
        scene: s.scene,
        baseVersion: s.version,
        name: s.name,
        autosave,
      });
      s.markSaved(result.version, result.scene, { scene: s.scene, name: s.name });
      return null;
    } catch (e) {
      if (isApiError(e) && e.code === 'VERSION_CONFLICT') message = t('editor.conflict');
      else if (isApiError(e) && e.code === 'PLACEMENT_BLOCKED')
        message = t('editor.blockedSave', { reason: blockedSaveReason(t, e.details) ?? t('apiErrors.PLACEMENT_BLOCKED') });
      else if (isApiError(e) && e.code === 'QUOTA_EXCEEDED') {
        navigate('/plans', { state: { reason: 'quota' } });
        return t('apiErrors.QUOTA_EXCEEDED', { defaultValue: toErrorText(t, e) });
      } else message = toErrorText(t, e);
      setSaveError(message);
      return message;
    }
  };
  const saveNow = async () => {
    await doSave();
  };
  // Task 61-H: the room form saves the open design before a room PATCH (the latest doSave, through a ref).
  const doSaveRef = useRef(doSave);
  useEffect(() => {
    doSaveRef.current = doSave;
  });
  useEffect(() => {
    useEditorStore.setState({ flushDesignSave: () => doSaveRef.current() });
    return () => useEditorStore.setState({ flushDesignSave: undefined });
  }, []);

  // Autosave after idle (FR-DSN-11); also warn on unload when dirty (NFR-REL-02).
  const dirty = useEditorStore((s) => s.dirty);
  const lastChangeAt = useEditorStore((s) => s.lastChangeAt);
  const roomSavePending = useEditorStore((s) => s.roomSavePending);
  const timer = useRef<number | null>(null);
  useEffect(() => {
    if (timer.current) window.clearTimeout(timer.current);
    if (!store.readOnly && dirty && lastChangeAt && !roomSavePending)
      timer.current = window.setTimeout(() => void doSave(true), AUTOSAVE_IDLE_MS);
    return () => {
      if (timer.current) window.clearTimeout(timer.current);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [dirty, lastChangeAt, roomSavePending]);
  useEffect(() => {
    const onUnload = (e: BeforeUnloadEvent) => {
      if (!useEditorStore.getState().readOnly && useEditorStore.getState().dirty)
        e.preventDefault();
    };
    window.addEventListener('beforeunload', onUnload);
    return () => window.removeEventListener('beforeunload', onUnload);
  }, []);

  // Keyboard: Delete, Ctrl+Z / Ctrl+Shift+Z, R rotate, Ctrl+S save, Ctrl+D duplicate, Escape closes the open panel
  // (or, with no panel open, clears the selection).
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => editorKeydown(event, () => doSave());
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
        onSave={saveNow}
        saveError={saveError}
        placeNotice={placeNotice}
        spotsNotice={spotsAdded > 0 && liveSpots > 0 ? <DefaultSpotsNotice count={spotsAdded} onDismiss={dismissSpots} /> : null}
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
      <ToastViewport />
    </>
  );
}
