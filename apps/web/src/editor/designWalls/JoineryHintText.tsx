import { useTranslation } from 'react-i18next';
import { useEditorStore } from '../editor.store';

/**
 * LV-8f §3.4: the feedback of a move that was HELD by design joinery (`placementHint.kind === 'joinery'`, set by the editor store). Renders nothing
 * otherwise, so an editor without joinery is unchanged. The hint clears on the next hint-less move or on drag end (the store's own rules).
 */
export function JoineryHintText() {
  const { t } = useTranslation();
  const joinery = useEditorStore((s) => s.placementHint?.kind === 'joinery');
  if (!joinery) return null;
  return (
    <p role="status" data-testid="joinery-hint" className="pointer-events-none absolute inset-x-4 top-16 z-20 mx-auto w-fit max-w-[90vw] rounded-xl bg-amber-50/95 px-3 py-2 text-xs text-amber-800 shadow">
      {t('editor.placement.blockedJoinery')}
    </p>
  );
}
