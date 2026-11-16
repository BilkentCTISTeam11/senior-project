import { Palette, RefreshCw, RotateCcw, RotateCw, SlidersHorizontal, Trash2, Unlink, X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { type PlacedItem } from '@keyif/scene-schema';
import { focusEditorMenu } from './capturedAccessibility';
import { useEditorStore } from './editor.store';
import { FloatingSelectionToolbar } from './FloatingSelectionToolbar';
import { modularCopy } from '../configurator/modularCopy';
import { GROUP_TURN_DEGREES, moduleFinishTargets } from './modularEditing';
import { ToolbarButton } from './three/ToolbarButton';
import { useGroupAccess } from './useGroupAccess';

/**
 * MOD-3 §3.2: the selection toolbar of a modular group member. It acts on the whole group: Yeniden yapılandır, Döndür ∓15°,
 * the member's finish picker, Dağıt and Sil. A read-only fallback group (structural issue or an unavailable revision) offers
 * only Dağıt and Sil; the flag off or a system that is not ACTIVE hides Yeniden yapılandır and the finish picker. Every
 * target is 44 px (`large`). The arrow-key nudge is documented in the toolbar's tooltip.
 */
export function GroupToolbar({ item }: { item: PlacedItem }) {
  const { t } = useTranslation();
  const access = useGroupAccess(item.id);
  const openSheet = useEditorStore((s) => s.openSheet);
  const openModularSheet = useEditorStore((s) => s.openModularSheet);
  const rotateBy = useEditorStore((s) => s.rotateCompositionBy);
  const ungroup = useEditorStore((s) => s.ungroupComposition);
  const requestRemove = useEditorStore((s) => s.requestRemoveItem);
  // A member whose group record is missing is read-only: only Dağıt (drops its group claim) and Kaldır.
  const groupId = access?.comp.id ?? item.compositionId;
  if (groupId === undefined) return null;
  const comp = access?.comp;
  // MOD-9c: a storage group's toolbar reads "Raf sistemi araçları".
  const copy = modularCopy(access?.entry?.kind);
  const module = comp?.modules.find((m) => m.itemId === item.id);
  const finishes =
    access?.canConfigure && access.entry && access.rev && module ? moduleFinishTargets(access.entry, access.rev, module.moduleKey) : [];
  return (
    <FloatingSelectionToolbar label={t(copy('editor.modular.toolbar'))} hint={access?.canLayout ? t(copy('editor.modular.toolbarHint')) : undefined}>
      {access?.canConfigure && comp && (
        <ToolbarButton large label={t('editor.modular.reconfigure')} onClick={() => openModularSheet({ mode: 'reconfigure', compositionId: comp.id })}>
          <SlidersHorizontal className="size-4" aria-hidden />
        </ToolbarButton>
      )}
      {finishes.length > 1 && (
        <ToolbarButton large label={t('editor.modular.finish')} onClick={() => openSheet('variant')}>
          <Palette className="size-4" aria-hidden />
        </ToolbarButton>
      )}
      {access?.canLayout && comp && (
        <>
          <ToolbarButton large label={t('editor.modular.rotateLeft')} onClick={() => rotateBy(-GROUP_TURN_DEGREES, groupId)}>
            <RotateCcw className="size-4" aria-hidden />
          </ToolbarButton>
          <ToolbarButton large label={t('editor.modular.rotateRight')} onClick={() => rotateBy(GROUP_TURN_DEGREES, groupId)}>
            <RotateCw className="size-4" aria-hidden />
          </ToolbarButton>
          {/* M9-7a: `rotateCompositionBy` takes degrees; a group is a floor item, a ceiling one has no visible 180. */}
          {item.anchor !== 'CEILING' && (
            <ToolbarButton large label={t('editor.turn180')} onClick={() => rotateBy(180, groupId)}>
              <RefreshCw className="size-4" aria-hidden />
            </ToolbarButton>
          )}
        </>
      )}
      <ToolbarButton large label={t('editor.modular.ungroup')} onClick={() => ungroup(groupId)}>
        <Unlink className="size-4" aria-hidden />
      </ToolbarButton>
      <ToolbarButton large danger label={t('editor.delete')} onClick={() => requestRemove(item.id)}>
        <Trash2 className="size-4" aria-hidden />
      </ToolbarButton>
      <ToolbarButton
        cornerOnPhone
        label={t('editor.shell.deselect')}
        onClick={() => {
          useEditorStore.getState().select(null);
          useEditorStore.getState().announceShell('editor.shell.deselected');
          focusEditorMenu();
        }}
      >
        <X className="size-4" aria-hidden />
      </ToolbarButton>
    </FloatingSelectionToolbar>
  );
}
