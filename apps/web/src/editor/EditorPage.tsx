import { editorKeydown } from './editorShortcuts';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { isApiError } from '../api/client';
import { Alert } from '../components/ui/Alert';
import { ToastViewport } from '../components/ui/Toast';
import { fetchProductsBatch, fetchTemplateCatalog, missingSceneCapabilities, useDesign, useRoom, useSaveDesign } from './editor.api';
import { useEditorStore } from './editor.store';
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
  // CV3-01a (review C-F10): a design that needs a scene capability this build lacks opens read-only, so nothing is
  // edited that could never be saved.
  const outdatedScene = design.data ? missingSceneCapabilities(design.data.scene).length > 0 : false;
  const loaded = useEditorStore((s) => s.designId === designId && s.scene !== null && (!s.readOnly || outdatedScene));
  const editable = loaded && !outdatedScene;
  useEditorDeepLink(designId, editable);
  const [shareOpen, setShareOpen] = useState(false);
  const { notice: placeNotice, spotsAdded, dismissSpots } = useEditorIntents(designId, editable);
  // The notice goes once no default spot is left (removed, or the placement undone).
  const liveSpots = useDefaultSpotCount();
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);
  // CV3-01a: the API refused this build's save (the design needs a scene capability it lacks): no further saves.
  const outdated = useRef(false);
  // A save refused as too large (413) stops autosave until a manual save succeeds.
  const autosaveOff = useRef(false);

  // Load: design + room + catalog snapshot for every product in the scene.
  useEffect(() => {
    if (!design.data || !room.data || loaded) return;
    let active = true;
    // Items, plus the surface and door/window products the scene refers to (46b, 50-A).
    const ids = editorProductIds(design.data.scene, room.data.document);
    fetchProductsBatch(ids)
      // CV3-01b §6.1: the template catalogue from the §5 reads (no request without template products).
      .then(async (products) => ({ products, templates: await fetchTemplateCatalog(design.data!.scene, products) }))
      .then(({ products, templates }) => {
        if (!active) return;
        useEditorStore.getState().load({
          designId: design.data!.id,
          roomId: room.data!.id,
          name: design.data!.name,
          version: design.data!.version,
          room: room.data!.document,
          scene: design.data!.scene,
          products,
          templates,
          customFurnitureEnabled: design.data!.features?.customFurniture ?? false,
          readOnly: outdatedScene,
        });
        if (outdatedScene) {
          outdated.current = true;
          setSaveError(t('apiErrors.SCENE_CAPABILITY_REQUIRED'));
        }
      })
      .catch((e) => {
        if (active) setLoadError(toErrorText(t, e));
      });
    return () => {
      active = false;
    };
  }, [design.data, room.data, loaded, outdatedScene, t]);

  const doSave = async (autosave = false) => {
    const s = useEditorStore.getState();
    if (s.readOnly || !s.scene || !s.designId || save.isPending) return;
    if (outdated.current) {
      setSaveError(t('apiErrors.SCENE_CAPABILITY_REQUIRED'));
      return;
    }
    setSaveError(null);
    try {
      const result = await save.mutateAsync({
        scene: s.scene,
        baseVersion: s.version,
        name: s.name,
        autosave,
      });
      s.markSaved(result.version, result.scene, { scene: s.scene, name: s.name });
      autosaveOff.current = false;
    } catch (e) {
      if (isApiError(e) && e.code === 'VERSION_CONFLICT') setSaveError(t('editor.conflict'));
      else if (isApiError(e) && e.code === 'SCENE_CAPABILITY_REQUIRED') {
        outdated.current = true;
        if (timer.current) window.clearTimeout(timer.current);
        setSaveError(t('apiErrors.SCENE_CAPABILITY_REQUIRED'));
      }
      else if (isApiError(e) && (e.code === 'PAYLOAD_TOO_LARGE' || e.statusCode === 413)) {
        autosaveOff.current = true;
        if (timer.current) window.clearTimeout(timer.current);
        setSaveError(t('apiErrors.PAYLOAD_TOO_LARGE'));
      }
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
    if (!store.readOnly && !outdated.current && !autosaveOff.current && dirty && lastChangeAt)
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
        onSave={doSave}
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
          onSave={doSave}
          onClose={() => setShareOpen(false)}
          image
        />
      )}
      <ToastViewport />
    </>
  );
}
