import { X } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { focusEditorMenu } from './capturedAccessibility';
import { useEditorStore } from './editor.store';
import { ToolbarButton } from './ToolbarButton';

/**
 * CV3-05a6: the "Seçimi bırak" X shared by the item, shell and kitchen-member toolbars: clears the selection, announces it and
 * moves keyboard focus to a stable control (the toolbar and the focused X go away).
 */
export function DeselectButton({ cornerOnPhone }: { cornerOnPhone?: boolean }) {
  const { t } = useTranslation();
  return (
    <ToolbarButton
      cornerOnPhone={cornerOnPhone}
      label={t('editor.shell.deselect')}
      onClick={() => {
        useEditorStore.getState().select(null);
        useEditorStore.getState().announceShell('editor.shell.deselected');
        focusEditorMenu();
      }}
    >
      <X className="size-4" aria-hidden />
    </ToolbarButton>
  );
}
