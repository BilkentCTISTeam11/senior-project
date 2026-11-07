/**
 * CV3-05a §6.2 (05a3) — the module palette of the Mutfak tool, grouped Alt / Üst / Boy / Köşe / Dolgu & panel, with
 * no vendor and no price. A tap inserts after the selected member (in its run), else starts "Hedef seçin": the 3D
 * view shows "+" chips where the module may go (`KitchenTargetChips`).
 */
import { useMemo } from 'react';
import { useTranslation } from 'react-i18next';
import { layoutRuns, runKindAccepts } from '@keyif/scene-engine';
import type { ConfigModuleType } from '@keyif/scene-schema';
import { cn } from '../lib/cn';
import { dimsOf, useEditorStore } from './editor.store';

const GROUPS: { key: string; types: ConfigModuleType[]; panelOnly?: boolean }[] = [
  { key: 'base', types: ['BASE', 'BASE_SINK', 'BASE_DRAWER'] },
  { key: 'wall', types: ['WALL'], panelOnly: false },
  { key: 'tall', types: ['TALL', 'TALL_APPLIANCE'] },
  { key: 'corner', types: ['BASE_CORNER_L', 'BASE_CORNER_BLIND', 'WALL_CORNER'] },
  { key: 'filler', types: ['FILLER', 'END_PANEL', 'WALL'], panelOnly: true },
];

export function KitchenPalette() {
  const { t } = useTranslation();
  const lineId = useEditorStore((s) => s.kitchenCatalog.lineId);
  const templates = useEditorStore((s) => s.templates);
  const products = useEditorStore((s) => s.products);
  const insert = useEditorStore((s) => s.kitchenInsert);
  const groups = useMemo(() => {
    const entries = [...templates.entries()].filter(([, e]) => e.lineId === lineId && e.lineStatus === 'ACTIVE' && e.available && e.revisions.has(e.currentRev));
    return GROUPS.map((g) => ({
      key: g.key,
      items: entries
        .filter(([, e]) => {
          if (!g.types.includes(e.moduleType)) return false;
          if (e.moduleType !== 'WALL' || g.panelOnly === undefined) return true;
          return Object.hasOwn(e.revisions.get(e.currentRev)!.options, 'panelOnly') === g.panelOnly;
        })
        .map(([id]) => ({ id, name: products[id]?.name ?? id }))
        .sort((a, b) => a.name.localeCompare(b.name, 'tr')),
    })).filter((g) => g.items.length);
  }, [templates, lineId, products]);

  const pick = (productId: string) => {
    const s = useEditorStore.getState();
    const entry = s.templates.get(productId);
    const member = s.selectedId ? s.scene?.items.find((i) => i.id === s.selectedId && i.runId !== undefined && i.slot === undefined) : undefined;
    if (member && entry && s.room && s.scene) {
      const run = s.scene.kitchenRuns?.find((r) => r.id === member.runId);
      if (run && runKindAccepts(run.kind, entry.moduleType)) {
        // After the selected member, in its run (the far side of it, in t).
        const l = layoutRuns(s.room, s.scene, dimsOf(s.products), s.templates).runs.get(run.id);
        const m = l?.members.find((x) => x.item.id === member.id);
        if (m) {
          const r = s.insertModule(run.id, productId, m.t1);
          if (r.ok && r.ids?.[0]) s.select(r.ids[0]);
          return;
        }
      }
    }
    s.setKitchenInsert(insert?.productId === productId ? null : { productId });
  };

  return (
    <div data-testid="kitchen-palette">
      {insert && (
        <div role="status" className="mb-2 flex items-center gap-2 rounded-lg bg-emerald-50 p-2 text-[13px] text-ink-950" data-testid="kitchen-target-hint">
          <span className="flex-1">{t('editor.kitchen.palette.pickTarget')}</span>
          <button type="button" className="h-9 rounded-full border border-ink-200 px-3 text-xs font-medium" onClick={() => useEditorStore.getState().setKitchenInsert(null)}>
            {t('common.cancel')}
          </button>
        </div>
      )}
      {groups.map((g) => (
        <div key={g.key} className="mb-3">
          <h4 className="mb-1.5 text-xs font-semibold uppercase tracking-wide text-ink-700">{t(`editor.kitchen.palette.group.${g.key}`)}</h4>
          <ul className="grid grid-cols-2 gap-1.5">
            {g.items.map((item) => (
              <li key={item.id}>
                <button
                  type="button"
                  data-testid={`kitchen-palette-${item.id}`}
                  aria-pressed={insert?.productId === item.id}
                  onClick={() => pick(item.id)}
                  className={cn(
                    'min-h-11 w-full rounded-lg border px-2 py-1.5 text-left text-[13px] font-medium',
                    insert?.productId === item.id ? 'border-emerald-500 bg-emerald-50' : 'border-ink-200 bg-white hover:bg-ink-100',
                  )}
                >
                  {item.name}
                </button>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </div>
  );
}
