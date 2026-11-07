/**
 * CV3-05a3 review (a11y B1) — "Dizideki modüller": every run's modules in run order as a list of buttons. It is the way to
 * select a module without a pointer (the canvas has no accessibility tree), it gives the run order to people who cannot
 * see it, and each row has its own "Ayarla". The row is named "Dizi 1, Alt, 3. modül: Evye dolabı, 80 cm"; the selected
 * one is `aria-current`. Rows are the focus targets after an insert or a removal (`kitchenFocus`).
 */
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { layoutRuns } from '@keyif/scene-engine';
import { cn } from '../lib/cn';
import { dimsOf, useEditorStore } from './editor.store';
import { selectSteadyScene } from './kitchenPreview';

export function KitchenModuleList() {
  const { t } = useTranslation();
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore(selectSteadyScene);
  const templates = useEditorStore((s) => s.templates);
  const products = useEditorStore((s) => s.products);
  const selectedId = useEditorStore((s) => s.selectedId);
  const runs = useMemo(() => {
    if (!room || !scene) return [];
    let n = 0;
    return [...layoutRuns(room, scene, dimsOf(products), templates).runs.values()].map((l) => ({ l, n: ++n })).filter(({ l }) => l.members.length > 0);
  }, [room, scene, products, templates]);
  if (!runs.length) return null;
  const total = runs.reduce((sum, r) => sum + r.l.members.length, 0);
  return (
    <details open className="mb-3" data-testid="kitchen-module-list">
      <summary className="flex min-h-11 cursor-pointer items-center text-[13px] font-semibold text-ink-950">{t('editor.kitchen.module.listTitle', { count: total })}</summary>
      {runs.map(({ l, n }) => {
        const run = t('editor.kitchen.module.runLabel', { n, kind: t(`editor.kitchen.module.kind.${l.run.kind}`) });
        return (
          <section key={l.run.id} aria-label={run} className="mb-2">
            <h4 className="mb-1 text-xs font-semibold uppercase tracking-wide text-ink-700">{run}</h4>
            <ol className="space-y-1">
              {l.members.map((m, k) => {
                const name = products[m.item.productId]?.name ?? m.item.productId;
                const cm = Math.round(m.width * 100);
                const selected = selectedId === m.item.id;
                return (
                  <li key={m.item.id} data-module-row={m.item.id} className="flex gap-1.5">
                    <button
                      type="button"
                      aria-current={selected || undefined}
                      aria-label={t('editor.kitchen.module.row', { run, n: k + 1, name, cm })}
                      onClick={() => useEditorStore.getState().select(m.item.id)}
                      className={cn(
                        'min-h-11 flex-1 rounded-lg border px-3 py-1.5 text-left text-[13px]',
                        selected ? 'border-emerald-500 bg-emerald-50 font-semibold' : 'border-ink-200 bg-white',
                      )}
                    >
                      {k + 1}. {name} <span className="text-ink-700">{cm} cm</span>
                    </button>
                    <button
                      type="button"
                      aria-label={t('editor.kitchen.module.adjustNamed', { name })}
                      onClick={() => useEditorStore.getState().openKitchenModule(m.item.id)}
                      className="min-h-11 rounded-lg border border-ink-200 bg-white px-3 text-[13px] font-medium"
                    >
                      {t('editor.kitchen.module.adjust')}
                    </button>
                  </li>
                );
              })}
            </ol>
          </section>
        );
      })}
    </details>
  );
}
