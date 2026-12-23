import { Info } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import type { EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { ToolbarButton } from '../ToolbarButton';

/** PRO-V1-8: the "Ürün bilgisi" button of the selection toolbar; nothing for a catalogue product. The toolbar exists only in the owner's editor. */
export function ExternalInfoButton({ product }: { product: EditorProduct }) {
  const { t } = useTranslation();
  const openSheet = useEditorStore((s) => s.openSheet);
  if (!product.external) return null;
  return (
    <ToolbarButton testId="external-info-button" label={t('editor.external.info')} onClick={() => openSheet('externalInfo')}>
      <Info className="size-4" aria-hidden />
    </ToolbarButton>
  );
}
