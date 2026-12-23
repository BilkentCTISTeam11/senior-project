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
    // The toolbar is drawn by the canvas's own renderer and can come back just before the sheet leaves the page.
    const active = document.activeElement;
    if (mine && (!active || active === document.body || active.closest('[role="dialog"]'))) button.current?.focus();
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
