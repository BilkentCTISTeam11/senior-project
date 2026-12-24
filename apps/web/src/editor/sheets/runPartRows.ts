import type { TFunction } from 'i18next';
import type { RunCostLine, TemplateCatalog } from '@keyif/scene-engine';

/** One worktop, plinth or cornice of a run: what it is, its finish and length, and a worktop's joints and cutouts. */
export interface RunPartRow {
  key: string;
  name: string;
  finish: string | null;
  lengthM: number;
  extras: string[];
}

/** CV3-04 §8.9: the run quantities of the cost sheet, for its rows and for the Excel list. */
export function runPartRows(lines: readonly RunCostLine[], templates: TemplateCatalog, language: string, t: TFunction): RunPartRow[] {
  const finishLabel = (lineId: string, kind: 'worktop' | 'frontFinish', id: string | null) => {
    if (id === null) return null;
    for (const entry of templates.values())
      if (entry.lineId === lineId) {
        const option = entry.lineOptions[kind].find((o) => o.id === id);
        return option ? (language.startsWith('tr') ? option.labelTr : option.labelEn) : id;
      }
    return id;
  };
  const rows: RunPartRow[] = [];
  for (const line of lines) {
    if (line.worktop) {
      const w = line.worktop;
      rows.push({
        key: `${line.runId}:worktop`,
        name: t('editor.costRuns.worktop'),
        finish: finishLabel(line.lineId, 'worktop', w.finish),
        lengthM: w.lengthM,
        // 04c review 8: joints and cutouts only when there are any (no "0 ek").
        extras: [
          ...(w.joints + w.cornerJoints ? [t('editor.costRuns.joints', { count: w.joints + w.cornerJoints })] : []),
          ...(w.cutouts.length ? [t('editor.costRuns.cutouts', { count: w.cutouts.length })] : []),
        ],
      });
    }
    for (const part of ['plinth', 'cornice'] as const) {
      const run = line[part];
      if (run)
        rows.push({ key: `${line.runId}:${part}`, name: t(`editor.costRuns.${part}`), finish: finishLabel(line.lineId, 'frontFinish', run.finish), lengthM: run.lengthM, extras: [] });
    }
  }
  return rows;
}
