import { useTranslation } from 'react-i18next';
import { useEditorStore } from './editor.store';
import { selectEffectiveCapturedObjects } from './capturedSelectors';
import { capturedLabel } from './capturedEdits';

export function focusEditorMenu() {
  if (typeof document !== 'undefined')
    document.querySelector<HTMLElement>('[data-editor-menu-trigger]')?.focus();
}

/** Persistent, initially empty: assistive technology observes subsequent text updates. */
export function EditorAnnouncements() {
  const { t, i18n } = useTranslation();
  const objects = useEditorStore(selectEffectiveCapturedObjects);
  const capturedId = useEditorStore((s) => s.selectedCapturedId);
  const selectedId = useEditorStore((s) => s.selectedId);
  const notice = useEditorStore((s) => s.capturedNotice);
  const productName = useEditorStore((s) => {
    const item = s.scene?.items.find((candidate) => candidate.id === s.selectedId);
    return item ? s.products[item.productId]?.name : undefined;
  });
  const captured = objects.find((object) => object.id === capturedId && object.visible);
  const message = captured
    ? t('editor.selectedScanned', { name: capturedLabel(captured, i18n.language) })
    : selectedId && productName
      ? t('editor.selectedItem', { name: productName })
      : notice === 'hidden'
        ? t('editor.hiddenCapturedNotice')
        : '';
  return (
    <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
      {message}
    </div>
  );
}
