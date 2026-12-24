import { Info } from 'lucide-react';
import { useEffect, useRef } from 'react';
import { useTranslation } from 'react-i18next';
import type { EditorProduct } from '../editor.api';
import { useEditorStore } from '../editor.store';
import { ToolbarButton } from '../ToolbarButton';

/** The item whose sheet was opened from the button. The toolbar is unmounted while a sheet is open, so the button that comes back takes the focus. */
let openedFor: string | null = null;

/** PRO-V1-8: the "Ürün bilgisi" button of the selection toolbar; nothing for a catalogue product. The toolbar exists only in the owner's editor. */
export function ExternalInfoButton({ product }: { product: EditorProduct }) {
  const { t } = useTranslation();
  const openSheet = useEditorStore((s) => s.openSheet);
  const button = useRef<HTMLButtonElement>(null);
  useEffect(() => {
    const mine = openedFor !== null && openedFor === useEditorStore.getState().selectedId;
    openedFor = null;
    if (!mine) return;
    // A frame later: the closing sheet first gives the focus to its own opener (the add button, when the product came from the phone's small catalogue).
    // Not cancelled on unmount: StrictMode runs the effect twice and the second run has nothing to claim; without a button it does nothing.
    requestAnimationFrame(() => button.current?.focus());
  }, []);
  if (!product.external) return null;
  return (
    <ToolbarButton
      ref={button}
      testId="external-info-button"
      label={t('editor.external.info')}
      onClick={() => {
        openedFor = useEditorStore.getState().selectedId;
        openSheet('externalInfo');
      }}
    >
      <Info className="size-4" aria-hidden />
    </ToolbarButton>
  );
}
