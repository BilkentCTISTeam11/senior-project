import { ChevronLeft, Redo2, Undo2 } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useNavigate, useParams } from 'react-router';
import { isApiError } from '../api/client';
import { formatPrice } from '../catalog/catalog.api';
import { Alert } from '../components/ui/Alert';
import { Chip } from '../components/ui/Chip';
import { fetchProductsBatch, useDesign, useRoom, useSaveDesign } from './editor.api';
import { type CameraMode, useEditorStore } from './editor.store';
import { FloorPlanView } from './FloorPlanView';
import { CatalogSheet } from './sheets/CatalogSheet';
import { CostSheet, useCostSummary } from './sheets/CostSheet';
import { FloorSheet, LightingSheet, VariantSheet, WallSheet } from './sheets/StyleSheets';
import { Viewport } from './three/Viewport';

const AUTOSAVE_IDLE_MS = 2 * 60 * 1000; // FR-DSN-11

/** Screen 10 — Design editor [FR-DSN-01…04, 10, 11, 15…18, 20, 22, 23, 25, 26 · FR-MOB-05]. */
export function EditorPage() {
  const { t } = useTranslation();
  const { designId } = useParams();
  const navigate = useNavigate();
  const design = useDesign(designId);
  const room = useRoom(design.data?.roomId);
  const save = useSaveDesign(designId);
  const store = useEditorStore();
  const loaded = useEditorStore((s) => s.designId === designId && s.scene !== null);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [saveError, setSaveError] = useState<string | null>(null);

  // Load: design + room + catalog snapshot for every product in the scene.
  useEffect(() => {
    if (!design.data || !room.data || loaded) return;
    const ids = [...new Set(design.data.scene.items.map((i) => i.productId))];
    fetchProductsBatch(ids)
      .then((products) => {
        useEditorStore
          .getState()
          .load({
            designId: design.data!.id,
            roomId: room.data!.id,
            name: design.data!.name,
            version: design.data!.version,
            room: room.data!.document,
            scene: design.data!.scene,
            products,
          });
      })
      .catch((e) => setLoadError(isApiError(e) ? e.message : t('common.error')));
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
        setSaveError(t('editor.blockedSave', { reason: e.message }));
      else if (isApiError(e) && e.code === 'QUOTA_EXCEEDED')
        navigate('/plans', { state: { reason: 'quota' } });
      else setSaveError(isApiError(e) ? e.message : t('common.error'));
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

  // Keyboard: Delete, Ctrl+Z / Ctrl+Shift+Z, R rotate.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      const s = useEditorStore.getState();
      if ((e.target as HTMLElement)?.tagName === 'INPUT') return;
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
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  const cost = useCostSummary();
  const validation = useEditorStore((s) => s.validation);
  const blocks = validation?.issues.filter((i) => i.severity === 'BLOCK') ?? [];
  const warnings = validation?.issues.filter((i) => i.severity === 'WARNING') ?? [];
  const mode = store.cameraMode;
  const canEdit = mode !== 'FLOOR_PLAN';

  if (design.isError || room.isError || loadError)
    return (
      <div className="p-6">
        <Alert tone="danger">{loadError ?? t('common.error')}</Alert>
      </div>
    );
  if (!loaded) return <div className="p-6 text-ink-500">{t('common.loading')}</div>;

  const modes: { key: CameraMode; label: string }[] = [
    { key: 'ORBIT', label: t('editor.modes.orbit') },
    { key: 'TOP_DOWN', label: t('editor.modes.topDown') },
    { key: 'DOLLHOUSE', label: t('editor.modes.dollhouse') },
    { key: 'ELEVATION', label: t('editor.modes.elevation') },
  ];

  return (
    <div className="fixed inset-0 flex flex-col bg-ink-50" data-testid="editor">
      {/* App bar */}
      <header className="flex h-12 shrink-0 items-center gap-2 border-b border-ink-200 bg-white px-2">
        <Link
          to="/rooms"
          aria-label={t('common.back')}
          className="flex size-10 items-center justify-center rounded-full hover:bg-ink-100"
        >
          <ChevronLeft className="size-5" />
        </Link>
        <input
          value={store.name}
          onChange={(e) => store.setName(e.target.value)}
          aria-label={t('editor.designName')}
          className="min-w-0 flex-1 truncate bg-transparent text-base font-semibold focus:outline-none"
        />
        <span className="hidden text-xs text-ink-500 sm:inline">
          {save.isPending
            ? t('editor.saving')
            : dirty
              ? t('editor.unsaved')
              : t('editor.saved', { v: store.version })}
        </span>
        <button
          type="button"
          onClick={() => void doSave()}
          disabled={!dirty || save.isPending}
          className="h-9 rounded-lg bg-ink-950 px-3 text-sm font-semibold text-ink-50 disabled:bg-ink-300"
        >
          {t('common.save')}
        </button>
      </header>

      {saveError && (
        <div className="px-3 pt-2">
          <Alert tone="danger">
            {saveError}{' '}
            {saveError === t('editor.conflict') && (
              <button type="button" className="underline" onClick={() => window.location.reload()}>
                {t('editor.reload')}
              </button>
            )}
          </Alert>
        </div>
      )}

      {/* Viewport */}
      <div className="relative min-h-0 flex-1">
        {mode === 'FLOOR_PLAN' ? <FloorPlanView /> : <Viewport />}

        {/* Validation badges (FR-DSN-26) */}
        {(blocks.length > 0 || warnings.length > 0) && mode !== 'FLOOR_PLAN' && (
          <div className="pointer-events-none absolute left-3 top-3 max-w-[80%] space-y-1">
            {blocks.slice(0, 2).map((i, k) => (
              <p
                key={k}
                className="rounded-lg bg-danger-600 px-2 py-1 text-xs font-medium text-white"
              >
                {i.message}
              </p>
            ))}
            {warnings.slice(0, 2).map((i, k) => (
              <p
                key={k}
                className="rounded-lg bg-warning-600 px-2 py-1 text-xs font-medium text-white"
              >
                {i.message}
              </p>
            ))}
          </div>
        )}

        {/* Elevation wall switcher (FR-DSN-25) */}
        {mode === 'ELEVATION' && store.room && (
          <div className="absolute left-3 top-3 flex gap-1">
            {store.room.floorPolygon.map((_, i) => (
              <Chip
                key={i}
                active={store.elevationWall === i}
                onClick={() => store.setElevationWall(i)}
              >
                {t('editor.wallN', { n: i + 1 })}
              </Chip>
            ))}
          </div>
        )}

        {store.sheet === 'catalog' && <CatalogSheet onClose={() => store.openSheet(null)} />}
        {store.sheet === 'floor' && <FloorSheet onClose={() => store.openSheet(null)} />}
        {store.sheet === 'wall' && <WallSheet onClose={() => store.openSheet(null)} />}
        {store.sheet === 'lighting' && <LightingSheet onClose={() => store.openSheet(null)} />}
        {store.sheet === 'variant' && <VariantSheet onClose={() => store.openSheet(null)} />}
        {store.sheet === 'cost' && <CostSheet onClose={() => store.openSheet(null)} />}
      </div>

      {/* Toolbar (screen 10 chips) */}
      <div className="shrink-0 border-t border-ink-200 bg-white px-3 py-2">
        <div className="flex flex-wrap gap-2">
          <Chip onClick={() => store.requestCamera('reset')}>{t('editor.resetView')}</Chip>
          {modes.map((m) => (
            <Chip key={m.key} active={mode === m.key} onClick={() => store.setCameraMode(m.key)}>
              {m.label}
            </Chip>
          ))}
          <Chip
            onClick={store.undo}
            disabled={store.past.length === 0}
            aria-label={t('editor.undo')}
          >
            <Undo2 className="size-4" />
          </Chip>
          <Chip
            onClick={store.redo}
            disabled={store.future.length === 0}
            aria-label={t('editor.redo')}
          >
            <Redo2 className="size-4" />
          </Chip>
          <Chip
            active={store.sheet === 'catalog'}
            onClick={() => store.openSheet('catalog')}
            disabled={!canEdit}
          >
            + {t('editor.addProduct')}
          </Chip>
          <Chip active={store.sheet === 'floor'} onClick={() => store.openSheet('floor')}>
            {t('editor.floor')}
          </Chip>
          <Chip active={store.sheet === 'wall'} onClick={() => store.openSheet('wall')}>
            {t('editor.wall')}
          </Chip>
          <Chip active={store.sheet === 'lighting'} onClick={() => store.openSheet('lighting')}>
            {t('editor.lighting')}
          </Chip>
        </div>
      </div>

      {/* Bottom bar: 3D | 2D | Plan + running total (FR-DSN-16 "remains visible during editing") */}
      <div className="flex h-14 shrink-0 items-center gap-2 border-t border-ink-200 bg-ink-50 px-3 pb-[env(safe-area-inset-bottom)]">
        <Chip
          active={mode !== 'FLOOR_PLAN' && mode !== 'TOP_DOWN'}
          onClick={() => store.setCameraMode('ORBIT')}
        >
          3D
        </Chip>
        <Chip active={mode === 'TOP_DOWN'} onClick={() => store.setCameraMode('TOP_DOWN')}>
          2D
        </Chip>
        <Chip active={mode === 'FLOOR_PLAN'} onClick={() => store.setCameraMode('FLOOR_PLAN')}>
          {t('editor.plan')}
        </Chip>
        <button
          type="button"
          onClick={() => store.openSheet('cost')}
          className="ml-auto flex items-center gap-1 text-base font-semibold"
          data-testid="running-total"
        >
          {cost ? formatPrice(cost.total, cost.currency) : '—'} <span aria-hidden>›</span>
        </button>
      </div>
    </div>
  );
}
