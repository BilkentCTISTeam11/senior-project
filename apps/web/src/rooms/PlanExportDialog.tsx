import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card } from '../components/ui/Card';
import { Field } from '../components/ui/Field';
import { toErrorText } from '../lib/errorText';
import { handleHomeChanged, invalidateAfterHomeRename, updateHomePlanSettings, type HomeDetail } from './homes.api';
import { PlanExportAck } from './PlanExportAck';
import { buildDxfFiles, defaultZeroLevel, downloadTextFile, OUTER_WALL_MAX_M, OUTER_WALL_MIN_M, usePlanExportAck } from './planExport';

interface Props {
  home: HomeDetail;
  /** The level marked ±0,00; null = the default (entrance level). Shared with the area table on the page. */
  zeroLevelId: string | null;
  onZeroLevelChange: (levelId: string | null) => void;
  onClose: () => void;
}

const cmText = (m: number | null | undefined): string => (m == null ? '' : String(Math.round(m * 1000) / 10));

/** P3-8c-1: the export dialog: levels, ±0,00, outer wall thickness, the acknowledgement and the DXF download. */
export function PlanExportDialog({ home, zeroLevelId, onZeroLevelChange, onClose }: Props) {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const acknowledged = usePlanExportAck();
  const levels = [...home.levels].sort((a, b) => a.sortOrder - b.sortOrder);
  const [choice, setChoice] = useState<'all' | string>('all');
  const [thickness, setThickness] = useState(cmText(home.outerWallThickness));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const effectiveZero = zeroLevelId ?? defaultZeroLevel(home) ?? '';

  const download = async () => {
    setError(undefined);
    const trimmed = thickness.trim().replace(',', '.');
    let metres: number | null = null;
    if (trimmed !== '') {
      const raw = Number(trimmed);
      if (!Number.isFinite(raw) || raw / 100 < OUTER_WALL_MIN_M - 1e-9 || raw / 100 > OUTER_WALL_MAX_M + 1e-9) {
        setError('thickness');
        return;
      }
      metres = Math.round(raw * 10) / 1000;
    }
    setBusy(true);
    try {
      const stored = home.outerWallThickness ?? null;
      if (metres !== stored) {
        await updateHomePlanSettings(home.id, { outerWallThickness: metres }, home.updatedAt);
        await invalidateAfterHomeRename(queryClient);
      }
      const ids = choice === 'all' ? levels.map((l) => l.id) : [choice];
      for (const file of buildDxfFiles(home, ids, zeroLevelId, metres)) downloadTextFile(file.name, file.content, 'application/dxf');
    } catch (e) {
      setError(handleHomeChanged(queryClient, home.id, e) ? 'changed' : e);
    } finally {
      setBusy(false);
    }
  };

  return (
    <div
      className="fixed inset-0 z-40 flex items-center justify-center bg-ink-950/40 p-4"
      role="dialog"
      aria-modal="true"
      aria-labelledby="plan-export-title"
      onKeyDown={(event) => { if (event.key === 'Escape') { event.stopPropagation(); onClose(); } }}
    >
      <Card className="max-h-full w-full max-w-md overflow-y-auto rounded-[20px] bg-ink-50 p-5 shadow-xl">
        <h2 id="plan-export-title" className="text-[17px] font-semibold">{t('homes.export.title')}</h2>
        <div className="mt-4 space-y-4">
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t('homes.export.levels')}</span>
            <select className="h-12 w-full rounded-xl border border-ink-200 bg-white px-3" value={choice} onChange={(event) => setChoice(event.target.value)}>
              <option value="all">{t('homes.export.allLevels')}</option>
              {levels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </label>
          <label className="block text-sm">
            <span className="mb-1 block font-medium">{t('homes.export.zeroLevel')}</span>
            <select className="h-12 w-full rounded-xl border border-ink-200 bg-white px-3" value={effectiveZero} onChange={(event) => onZeroLevelChange(event.target.value)}>
              {levels.map((l) => <option key={l.id} value={l.id}>{l.name}</option>)}
            </select>
          </label>
          <Field
            label={t('homes.export.outerWall')}
            hint={t('homes.export.outerWallHint', { min: OUTER_WALL_MIN_M * 100, max: OUTER_WALL_MAX_M * 100 })}
            inputMode="decimal"
            value={thickness}
            onChange={(event) => setThickness(event.target.value)}
            error={error === 'thickness' ? t('homes.export.outerWallInvalid', { min: OUTER_WALL_MIN_M * 100, max: OUTER_WALL_MAX_M * 100 }) : undefined}
          />
          <PlanExportAck />
        </div>
        {Boolean(error) && error !== 'thickness' && <Alert tone="danger" className="mt-3">{error === 'changed' ? t('homes.changed') : toErrorText(t, error)}</Alert>}
        <div className="mt-5 flex justify-end gap-2">
          <Button size="sm" variant="secondary" onClick={onClose}>{t('common.close')}</Button>
          <Button size="sm" loading={busy} disabled={!acknowledged} onClick={() => void download()}>{t('homes.export.dxf')}</Button>
        </div>
      </Card>
    </div>
  );
}
