import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { effectiveFinish } from '@keyif/scene-engine';
import type { PlacedItem } from '@keyif/scene-schema';
import { cn } from '../../lib/cn';
import { fetchProductsBatch } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { moduleFinishTargets } from '../modularEditing';
import { useGroupAccess } from '../useGroupAccess';
import { Sheet } from './Sheet';

/**
 * MOD-3 §3.2: the variant picker of a modular group member. It offers only the finishes its system maps for this module
 * (`moduleFinishTargets`), never the product's own variants or its family; a pick is `setMemberFinish`. "Grupla aynı"
 * returns the module to the group finish. Disabled (with the reason) when the group cannot be configured.
 */
export function MemberFinishSheet({ item, onClose }: { item: PlacedItem; onClose: () => void }) {
  const { t, i18n } = useTranslation();
  const access = useGroupAccess(item.id);
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);
  if (!access?.entry || !access.rev) return null;
  const module = access.comp.modules.find((m) => m.itemId === item.id);
  if (!module) return null;
  const { entry, rev, comp } = access;
  const targets = moduleFinishTargets(entry, rev, module.moduleKey);
  const finishes = new Map(rev.finishes.map((f) => [f.key, f]));
  const current = effectiveFinish(comp, module);
  const language = i18n.language === 'en' ? 'en' : 'tr';
  const labelOf = (key: string) => {
    const f = finishes.get(key);
    return (language === 'en' ? f?.labelEn : undefined) ?? f?.labelTr ?? key;
  };
  const pick = async (finishKey: string | null) => {
    setBusy(true);
    setFailed(false);
    try {
      const store = useEditorStore.getState();
      const target = finishKey === null ? undefined : targets.find((x) => x.finishKey === finishKey);
      // The finish's product may not be in the scene yet: load it first, the store needs it to lay the group out.
      const missing = target && !Object.hasOwn(store.products, target.productId) ? await fetchProductsBatch([target.productId]) : [];
      store.setMemberFinish(item.id, finishKey, missing);
    } catch {
      setFailed(true);
    } finally {
      setBusy(false);
    }
  };
  const option = (active: boolean) =>
    cn(
      'flex min-h-11 w-full items-center gap-3 rounded-xl bg-white px-3 py-2 text-left text-sm ring-1 transition-shadow disabled:opacity-50',
      active ? 'ring-2 ring-emerald-500' : 'ring-ink-200 hover:ring-ink-300',
    );
  return (
    <Sheet title={t('editor.modular.finish')} onClose={onClose}>
      <div className="space-y-2" data-testid="member-finishes">
        {targets.map((target) => (
          <button
            key={target.finishKey}
            type="button"
            disabled={busy}
            aria-pressed={current === target.finishKey}
            data-testid={`member-finish-${target.finishKey}`}
            onClick={() => void pick(target.finishKey)}
            className={option(current === target.finishKey)}
          >
            <span
              aria-hidden
              className="size-5 rounded-full border border-ink-300"
              style={{ background: finishes.get(target.finishKey)?.colourHex ?? '#d4d4d8' }}
            />
            <span className="flex-1">{labelOf(target.finishKey)}</span>
          </button>
        ))}
        {module.finishKey !== undefined && (
          <button type="button" disabled={busy} data-testid="member-finish-same" onClick={() => void pick(null)} className={option(false)}>
            {t('editor.modular.sameAsGroup')}
          </button>
        )}
      </div>
      {failed && <p role="alert" className="mt-3 text-sm text-danger-600">{t('common.error')}</p>}
      <p className="mt-4 text-xs text-ink-500">{t('editor.modular.finishNote')}</p>
    </Sheet>
  );
}
