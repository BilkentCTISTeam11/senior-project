/** The texts of the cost sheet's kitchen, storage and run rows, shared by the sheet and its Excel list. */
import { useTranslation } from 'react-i18next';
import { isStorageEntry, type ReferencePrice, type RunCostLine } from '@keyif/scene-engine';
import { useEditorStore } from '../editor.store';
import { TOTAL_STEP_TRY, displayTry, inFamily, type EstimateFamily } from '../kitchenPrice';
import { useFrozenDuringRunDrag } from '../useFrozenDuringRunDrag';
import { runPartRows } from './runPartRows';

/**
 * CV3-04 §8.9: the run quantities as rows ("Tezgâh · Meşe laminat · 4,12 m · 1 ek · 2 kesim", "Baza · 6,30 m",
 * "Korniş · 3,40 m"); no price (05b/07 price them on the server).
 */
export function useRunPartTexts(lines: readonly RunCostLine[]): { key: string; text: string }[] {
  const { t, i18n } = useTranslation();
  const templates = useEditorStore((s) => s.templates);
  const metres = new Intl.NumberFormat(i18n.language, { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  return runPartRows(lines, templates, i18n.language, t).map((part) => ({
    key: part.key,
    text: [part.name, part.finish, t('editor.costRuns.length', { length: metres.format(part.lengthM) }), ...part.extras].filter(Boolean).join(' · '),
  }));
}

/** `editor.storage.estimate.*` for the storage family (the kitchen's text for what they share), else `editor.kitchen.estimate.*`. */
export function useEstimateText(family: EstimateFamily) {
  const { t } = useTranslation();
  return (name: string, options?: Record<string, string>) =>
    family === 'storage' ? t([`editor.storage.estimate.${name}`, `editor.kitchen.estimate.${name}`], options) : t(`editor.kitchen.estimate.${name}`, options);
}

/** The estimate rows of one family: their label and their amount in whole lira, KDV included. */
export function useKitchenEstimateRows(estimate: ReferencePrice | undefined, runLines: readonly RunCostLine[], family: EstimateFamily): { key: string; label: string; amount: number }[] {
  const { t } = useTranslation();
  const scene = useFrozenDuringRunDrag((s) => s.scene);
  const products = useEditorStore((s) => s.products);
  const templates = useEditorStore((s) => s.templates);
  const text = useEstimateText(family);
  const measures = new Map(useRunPartTexts(runLines).map((row) => [row.key, row.text]));
  // A run is a storage run when its line's templates are storage (the same test the engine prices it by).
  const storageLineIds = new Set([...templates.values()].filter((entry) => isStorageEntry(entry)).map((entry) => entry.lineId));
  const familyRuns = runLines.filter((r) => storageLineIds.has(r.lineId) === (family === 'storage'));
  return (estimate?.lines ?? []).filter((line) => inFamily(line, family)).map((line) => {
    let label: string;
    if (line.kind === 'module') {
      const item = scene?.items.find((i) => i.id === line.itemId);
      const name = item ? products[item.productId]?.name : undefined;
      // A line whose item is gone (scene and estimate disagree) names the module generically and shows no width.
      label = name && item?.config ? t('editor.kitchen.estimate.module', { name, cm: String(Math.round(item.config.width * 100)) }) : (name ?? text('moduleFallback'));
    } else {
      const index = familyRuns.findIndex((r) => r.runId === line.runId);
      const run =
        index < 0
          ? ''
          : family === 'storage'
            ? t('editor.storage.runLabel', { n: index + 1 })
            : t('editor.kitchen.module.runLabel', { n: index + 1, kind: t(`editor.kitchen.module.kind.${familyRuns[index]!.kind}`) });
      // The measures ("Tezgâh · Meşe laminat · 4,12 m · 1 ek") come from the quantity rows this group replaces.
      label = [measures.get(`${line.runId}:${line.kind}`) ?? t(`editor.costRuns.${line.kind}`), run].filter(Boolean).join(' · ');
    }
    return { key: `${line.kind}:${line.itemId ?? line.runId}`, label, amount: displayTry(line.kurus, TOTAL_STEP_TRY) };
  });
}
