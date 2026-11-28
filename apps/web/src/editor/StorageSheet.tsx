/**
 * CV3-09 §7.2 (09h) / CV3-09m (09m1, 09m2) — the storage tool's sheet, on the kitchen shell (a non-modal sheet; the 3D view stays usable).
 * While there is no run it shows the creation flow (`StorageCreateFlow`: wall, type and size, interior, look, "Oluştur" = one undo
 * step); once the tool is on a run it shows the wardrobe editor (`StorageEditor`: bölüm strip, tabs, footer). Every scene write is a run
 * action of the kitchen channel; this file holds the shell, the live region and the step derivation.
 */
import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useMe } from '../auth/auth.api';
import { useEditorStore } from './editor.store';
import { STORAGE_LINE_SLUG } from './kitchen';
import { selectSteadyScene } from './kitchenPreview';
import { Sheet } from './sheets/Sheet';
import { STORAGE_PRESETS, storageTemplateCandidates, type StoragePresetKey } from './storage';
import { StorageEditor } from './StorageEditor';
import { StorageCreateFlow } from './StorageCreateFlow';
import { useSheetHeightReport } from './useSheetHeightReport';

/** Phone: the creation steps need more than half the screen (two preset cards and the sticky footer); the 3D view keeps the top 30 %. */
const FLOW_HALF_RATIO = 0.7;

export function StorageSheet({ onClose, onSave }: { onClose: () => void; onSave?: () => Promise<void> }) {
  const { t } = useTranslation();
  const tool = useEditorStore((s) => s.storageTool);
  const status = useEditorStore((s) => s.storageCatalog.status);
  const seedKeys = useEditorStore((s) => s.storageCatalog.seedKeys);
  const loadLineCatalog = useEditorStore((s) => s.loadLineCatalog);
  const templates = useEditorStore((s) => s.templates);
  const scene = useEditorStore(selectSteadyScene);
  const stored = useEditorStore((s) => s.storageDraft);
  const setDraft = useEditorStore((s) => s.setStorageDraft);
  const setRunId = useEditorStore((s) => s.setStorageRunId);
  const setStep = useEditorStore((s) => s.setStorageStep);
  const me = useMe();
  const limit = me.data?.entitlements.placementsPerDesign.limit ?? null;

  const preset: StoragePresetKey = tool?.preset ?? 'wardrobe-hinged';
  const runId = tool?.runId ?? null;
  const runExists = !!runId && !!scene?.kitchenRuns?.some((r) => r.id === runId);
  // The run step is derived: a run the tool is on (created here or picked from the hub); undo of its creation falls back to the flow.
  const step: 'flow' | 'run' = runExists ? 'run' : 'flow';
  const [note, setNote] = useState('');
  const [flowLive, setFlowLive] = useState('');
  const [editorLive, setEditorLive] = useState('');
  const onLive = useCallback((text: string) => setFlowLive(text), []);
  const heading = useRef<HTMLHeadingElement>(null);
  const mounted = useRef(false);
  useEffect(() => {
    if (!mounted.current) {
      mounted.current = true;
      return;
    }
    heading.current?.focus();
  }, [step]);

  useEffect(() => {
    if (status === 'idle') void loadLineCatalog(STORAGE_LINE_SLUG);
  }, [status, loadLineCatalog]);
  useEffect(() => {
    if (!useEditorStore.getState().storageDraft && !runId) setDraft({ preset, picks: [] });
  }, [setDraft, preset, runId]);
  useSheetHeightReport('storage-sheet');

  const spec = STORAGE_PRESETS[stored?.preset ?? preset];
  const candidate = useMemo(() => storageTemplateCandidates(stored?.preset ?? preset, seedKeys)[0], [stored?.preset, preset, seedKeys]);
  const lineOptions = (candidate ? templates.get(candidate.main) : undefined)?.lineOptions;

  const body = () => {
    if (status === 'loading' || status === 'idle') return <p className="text-sm text-ink-700">{t('common.loading')}</p>;
    if (status === 'unavailable') return <p className="text-sm text-warning-700">{t('editor.storage.unavailable')}</p>;
    if (step === 'flow') return <StorageCreateFlow limit={limit} onSave={onSave} onLive={onLive} onCreated={(id, text) => {
        setRunId(id);
        setNote(text);
      }} />;

    return (
      <StorageEditor
        runId={runId!}
        lineOptions={lineOptions}
        headingRef={heading}
        onClose={onClose}
        onNewRun={() => {
          setRunId(null);
          setDraft({ preset, picks: [] });
          setStep(1);
        }}
        setNote={setNote}
        onLive={setEditorLive}
      />
    );
  };

  const live = status !== 'ready' ? (status === 'unavailable' ? t('editor.storage.unavailable') : '') : step === 'flow' ? flowLive : editorLive || note;
  return (
    <Sheet title={step === 'run' ? t(`editor.storage.run.${spec.family}`) : t('editor.storage.title')} onClose={onClose} modal={false} testId="storage-sheet" halfRatio={step === 'flow' ? FLOW_HALF_RATIO : undefined}>
      <p role="status" aria-live="polite" className="sr-only" data-testid="storage-live">
        {live}
      </p>
      {step === 'run' && note && <p className="mb-2 text-[13px] text-warning-700" data-testid="storage-note">{note}</p>}
      {body()}
    </Sheet>
  );
}
