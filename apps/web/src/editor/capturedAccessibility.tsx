import { useTranslation } from 'react-i18next';
import { useEditorStore } from './editor.store';
import { selectEffectiveCapturedObjects } from './capturedSelectors';
import { capturedLabel } from './capturedEdits';
import { shellLabel } from './shellSelection';
import { useIssueAnnouncement } from './IssueNotices';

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
  // 58-C (S11): a selected door, window, wall, floor or structure is announced too ("Kapı 1 seçildi").
  const shell = useEditorStore((s) => s.selectedShell);
  const room = useEditorStore((s) => s.room);
  const shellName = shell ? shellLabel(t, room, shell) : '';
  // "Seçim bırakıldı", "Kapı 1 silindi": said once nothing is selected any more.
  const shellNotice = useEditorStore((s) => s.shellNotice);
  const productName = useEditorStore((s) => {
    const item = s.scene?.items.find((candidate) => candidate.id === s.selectedId);
    return item ? s.products[item.productId]?.name : undefined;
  });
  // Task 59: new issues get their own polite region, so they never compete with the selection message.
  const issueAnnouncement = useIssueAnnouncement();
  const captured = objects.find((object) => object.id === capturedId && object.visible);
  const message = captured
    ? t('editor.selectedScanned', { name: capturedLabel(captured, i18n.language) })
    : selectedId && productName
      ? t('editor.selectedItem', { name: productName })
      : shellName
        ? t('editor.shell.selected', { name: shellName })
        : notice === 'hidden'
          ? t('editor.hiddenCapturedNotice')
          : shellNotice
            ? t(shellNotice.key, { name: shellNotice.name })
            : '';
  return (
    <>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true">
        {message}
      </div>
      <div className="sr-only" role="status" aria-live="polite" aria-atomic="true" data-testid="issue-announcer">
        <span key={issueAnnouncement.seq}>{issueAnnouncement.text}</span>
      </div>
    </>
  );
}
