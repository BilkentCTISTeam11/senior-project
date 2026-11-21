import { Sun } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { useEditorStore } from '../editor.store';
import { useDesignZoneEdit } from '../designZones/designZones.store';
import { useDesignWallEdit } from '../designWalls/designWalls.store';
import { useDesignOpeningEdit } from './designOpenings.store';
import { openingNoticeText } from './openingText';

const btn = 'min-h-11 min-w-11';

/**
 * LV-8g-2: the compact overlay of the skylight editor over the 2D plan (top right). Closed: one chip that opens the panel ("Işıklık"). Open: the snap
 * toggle, undo / redo (the editor's own history), the running tool's hint with Vazgeç, the LIVE refusal of a drag (the engine's code, in words) and the
 * last refusal. It reads `drag` only for the refusal line.
 */
export function DesignOpeningsPlanToolbar() {
  const { t } = useTranslation();
  const enabled = useEditorStore((s) => s.designOpeningsEnabled && !s.readOnly);
  const open = useDesignOpeningEdit((s) => s.open);
  const tool = useDesignOpeningEdit((s) => s.tool);
  const notice = useDesignOpeningEdit((s) => s.notice);
  const liveRefusal = useDesignOpeningEdit((s) => s.drag?.refusal ?? null);
  const snapOn = useDesignZoneEdit((s) => s.snapOn);
  const zonesOpen = useDesignZoneEdit((s) => s.surface !== null);
  const wallsOpen = useDesignWallEdit((s) => s.open);
  const othersOpen = zonesOpen || wallsOpen;
  const canUndo = useEditorStore((s) => s.past.length > 0);
  const canRedo = useEditorStore((s) => s.future.length > 0);
  if (!enabled) return null;
  if (!open) {
    if (othersOpen) return null;
    return (
      <div className="pointer-events-none absolute right-2 top-2 z-10" data-testid="design-openings-chip">
        <Button type="button" size="sm" className={`${btn} pointer-events-auto`} variant="secondary" data-testid="design-openings-open" onClick={() => {
          useEditorStore.getState().openSheet(null);
          useDesignOpeningEdit.getState().openPanel();
        }}>
          <Sun className="mr-1 size-4" aria-hidden />
          {t('editor.design.skylight.title')}
        </Button>
      </div>
    );
  }
  const ui = useDesignOpeningEdit.getState;
  const shown = liveRefusal ?? notice;
  return (
    <div className="pointer-events-none absolute inset-x-2 top-2 z-10 flex flex-col gap-2" data-testid="design-openings-toolbar">
      <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-2xl bg-ink-50/95 p-2 shadow-[0_6px_18px_rgba(26,23,20,0.16)] backdrop-blur">
        <Button type="button" size="sm" className={btn} variant={snapOn ? 'primary' : 'secondary'} aria-pressed={snapOn} data-testid="openings-plan-snap" onClick={() => useDesignZoneEdit.getState().toggleSnap()}>
          {t('editor.areaEdit.snap')}
        </Button>
        <Button type="button" size="sm" className={btn} variant="secondary" disabled={!canUndo} data-testid="openings-plan-undo" onClick={() => useEditorStore.getState().undo()}>
          {t('editor.areaEdit.undo')}
        </Button>
        <Button type="button" size="sm" className={btn} variant="secondary" disabled={!canRedo} data-testid="openings-plan-redo" onClick={() => useEditorStore.getState().redo()}>
          {t('editor.areaEdit.redo')}
        </Button>
        {tool !== 'select' && (
          <Button type="button" size="sm" className={btn} variant="secondary" data-testid="openings-plan-cancel" onClick={() => ui().setTool('select')}>
            {t('editor.design.zone.cancel')}
          </Button>
        )}
        <span className="text-xs text-ink-700" data-testid="openings-plan-hint">
          {t(tool === 'add' ? 'editor.design.skylight.hint.add' : 'editor.design.skylight.hint.select')}
        </span>
      </div>
      {shown && (
        <p role="alert" data-testid="openings-plan-notice" data-code={shown.code} className="pointer-events-auto rounded-xl bg-danger-50 px-3 py-2 text-xs text-danger-600">
          {openingNoticeText(t, shown)}
        </p>
      )}
    </div>
  );
}
