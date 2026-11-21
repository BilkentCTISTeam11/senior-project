import { PanelTop } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { useEditorStore } from '../editor.store';
import { useDesignZoneEdit } from '../designZones/designZones.store';
import { useDesignWallEdit } from './designWalls.store';
import { wallNoticeText } from './wallText';

const btn = 'min-h-11 min-w-11';

/**
 * LV-8f-2/3: the compact overlay of the wall editor over the 2D plan. Closed: one chip that opens the panel ("Duvar", the plan's way in; the 3D way is the
 * wall's selection toolbar). Open: the snap toggle, undo / redo (the editor's own history), the running tool's hint with Vazgeç, and the refusal text.
 * It never subscribes to `drag`.
 */
export function DesignWallsPlanToolbar() {
  const { t } = useTranslation();
  const enabled = useEditorStore((s) => s.designWallsEnabled && !s.readOnly);
  const open = useDesignWallEdit((s) => s.open);
  const tool = useDesignWallEdit((s) => s.tool);
  const start = useDesignWallEdit((s) => s.start);
  const notice = useDesignWallEdit((s) => s.notice);
  const snapOn = useDesignZoneEdit((s) => s.snapOn);
  const zonesOpen = useDesignZoneEdit((s) => s.surface !== null);
  const canUndo = useEditorStore((s) => s.past.length > 0);
  const canRedo = useEditorStore((s) => s.future.length > 0);
  if (!enabled) return null;
  if (!open) {
    if (zonesOpen) return null;
    return (
      <div className="pointer-events-none absolute left-2 top-2 z-10" data-testid="design-walls-chip">
        <Button type="button" size="sm" className={`${btn} pointer-events-auto`} variant="secondary" data-testid="design-walls-open" onClick={() => {
          useEditorStore.getState().openSheet(null);
          useDesignWallEdit.getState().openPanel();
        }}>
          <PanelTop className="mr-1 size-4" aria-hidden />
          {t('editor.design.wall.title')}
        </Button>
      </div>
    );
  }
  const ui = useDesignWallEdit.getState;
  const hint = tool === 'newWall' ? t(start ? 'editor.design.wall.hint.newWallSecond' : 'editor.design.wall.hint.newWall') : t('editor.design.wall.hint.select');
  return (
    <div className="pointer-events-none absolute inset-x-2 top-2 z-10 flex flex-col gap-2" data-testid="design-walls-toolbar">
      <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-2xl bg-ink-50/95 p-2 shadow-[0_6px_18px_rgba(26,23,20,0.16)] backdrop-blur">
        <Button type="button" size="sm" className={btn} variant={snapOn ? 'primary' : 'secondary'} aria-pressed={snapOn} data-testid="walls-plan-snap" onClick={() => useDesignZoneEdit.getState().toggleSnap()}>
          {t('editor.areaEdit.snap')}
        </Button>
        <Button type="button" size="sm" className={btn} variant="secondary" disabled={!canUndo} data-testid="walls-plan-undo" onClick={() => useEditorStore.getState().undo()}>
          {t('editor.areaEdit.undo')}
        </Button>
        <Button type="button" size="sm" className={btn} variant="secondary" disabled={!canRedo} data-testid="walls-plan-redo" onClick={() => useEditorStore.getState().redo()}>
          {t('editor.areaEdit.redo')}
        </Button>
        {tool !== 'select' && (
          <Button type="button" size="sm" className={btn} variant="secondary" data-testid="walls-plan-cancel" onClick={() => ui().setTool('select')}>
            {t('editor.design.zone.cancel')}
          </Button>
        )}
        <span className="text-xs text-ink-700" data-testid="walls-plan-hint">
          {hint}
        </span>
      </div>
      {notice && (
        <p role="alert" data-testid="walls-plan-notice" data-code={notice.code} className="pointer-events-auto rounded-xl bg-danger-50 px-3 py-2 text-xs text-danger-600">
          {wallNoticeText(t, notice)}
        </p>
      )}
    </div>
  );
}
