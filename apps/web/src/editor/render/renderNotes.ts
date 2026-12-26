import type { RenderSceneReport } from './buildRenderScene';

/**
 * LV-8i-1d: the plain-language notes under the picture, from the hand-over's report. Each appears only when it applies. Pure: returns i18n
 * keys with their values; the view translates them.
 */
export interface RenderNote {
  key: string;
  values?: Record<string, string | number>;
}

/** At most this many "could not be drawn" lines; the rest is summarised. */
export const MAX_ITEM_NOTES = 5;

const ITEM_NOTE: Partial<Record<RenderSceneReport['unsupported'][number]['kind'], string>> = {
  'recess-cutout': 'render.notes.recess',
  'loading-placeholder': 'render.notes.loading',
  'failed-model': 'render.notes.failedModel',
};

export function renderNotes(report: RenderSceneReport, nameOf: (itemId: string | undefined, fallback: string) => string): RenderNote[] {
  const notes: RenderNote[] = [];
  if (report.estimatedLights > 0) notes.push({ key: 'render.notes.estimated' });
  if (report.iesFallbacks) notes.push({ key: 'render.notes.iesFallback', values: { count: report.iesFallbacks } });
  if (report.estimatedBulbLayouts) notes.push({ key: 'editor.lightRingCount', values: { count: report.estimatedBulbLayouts } });
  if (report.dark) notes.push({ key: 'render.notes.dark' });
  const seen = new Set<string>();
  const items: RenderNote[] = [];
  for (const entry of report.unsupported) {
    const key = ITEM_NOTE[entry.kind] ?? 'render.notes.unsupported';
    const name = nameOf(entry.itemId, entry.name);
    const id = `${key}|${name}`;
    if (seen.has(id)) continue;
    seen.add(id);
    items.push({ key, values: { name } });
  }
  notes.push(...items.slice(0, MAX_ITEM_NOTES));
  if (items.length > MAX_ITEM_NOTES) notes.push({ key: 'render.notes.more', values: { count: items.length - MAX_ITEM_NOTES } });
  if (report.unknownExposureOpenings.length > 0) notes.push({ key: 'render.notes.interiorDoors' });
  return notes;
}
