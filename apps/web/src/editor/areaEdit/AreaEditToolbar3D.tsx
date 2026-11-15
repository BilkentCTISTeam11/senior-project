import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { useEditorStore } from '../editor.store';
import { useAreaEdit } from '../areaEdit.store';
import { areaEdit3dEnabled } from '../sheets/areaListGate';
import { isEdit3dMode } from './areaEdit3d';
import { issueText } from './areaEditErrors';

const P = 'editor.areaEdit';

/**
 * LV-8b step 4 (spec §1.1): the explicit "Düzenle" button of the 3D view. It is offered only in ORBIT / TOP_3D / DOLLHOUSE while
 * the area list is open (the draft exists). Entering flies the camera to TOP_3D (the existing `cameraTransition`, skipped under
 * `prefers-reduced-motion`) because a steep look-down keeps the drag well conditioned; below 75 deg from vertical the handles
 * dim and the hint says "Yukarıdan bak". A refused / reverted edit shows its named reason here. HTML overlay, so it never
 * re-renders per pointer move (it reads `lowAngle3d`, `notice`, not `drag`).
 */
export function AreaEditToolbar3D() {
  const { t } = useTranslation();
  const enabled = areaEdit3dEnabled();
  const mode = useEditorStore((s) => s.cameraMode);
  const readOnly = useEditorStore((s) => s.readOnly);
  const hasDraft = useAreaEdit((s) => s.draftRoom !== null);
  const edit3d = useAreaEdit((s) => s.edit3d);
  const selected = useAreaEdit((s) => s.selected);
  const low = useAreaEdit((s) => s.lowAngle3d);
  const notice = useAreaEdit((s) => s.notice);
  if (!enabled || readOnly || !hasDraft || !isEdit3dMode(mode)) return null;

  const toggle = () => {
    const next = !edit3d;
    useAreaEdit.getState().setEdit3d(next);
    if (next && mode !== 'TOP_3D') {
      const reduced = typeof window !== 'undefined' && window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
      if (!reduced) useEditorStore.getState().setCameraMode('TOP_3D');
    }
  };
  const hint = !edit3d ? null : low ? t(`${P}.lookDown`) : !selected ? t(`${P}.select3dHint`) : null;
  const reason = notice ? t(`${P}.reverted`, { reason: issueText(t, notice.code, selected?.kind ?? null, notice.message) }) : null;

  return (
    <div className="pointer-events-none absolute right-3 top-20 z-10 flex max-w-[min(80vw,320px)] flex-col items-end gap-2 md:top-24" data-testid="area-edit-3d-toolbar">
      <Button
        type="button"
        size="sm"
        className="pointer-events-auto min-h-11 min-w-11"
        variant={edit3d ? 'primary' : 'secondary'}
        aria-pressed={edit3d}
        data-testid="area-edit-3d-toggle"
        onClick={toggle}
      >
        {t(edit3d ? `${P}.done` : `${P}.edit`)}
      </Button>
      {(hint || reason) && (
        <p role="status" data-testid="area-edit-3d-hint" className="pointer-events-none rounded-xl bg-ink-950/90 px-3 py-2 text-sm font-medium text-white shadow-lg">
          {reason ?? hint}
        </p>
      )}
    </div>
  );
}
