import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { useEditorStore } from '../editor.store';
import { finishDrawing } from './DesignZonesPlanLayer';
import { useDesignZoneEdit } from './designZones.store';
import { zoneDragLines } from './ZoneDragPreview';
import { zoneNoticeText } from './zoneText';
import { useEffect, useRef, useState } from 'react';

const btn = 'min-h-11 min-w-11';

/**
 * LV-8e-3: the compact toolbar of the zone editor over the 2D plan (an HTML overlay like the 8b one): Yapış, Geri al / İleri al (the editor's own
 * history), the running tool's hint with Bitti / Vazgeç, the refusal text and the live region. It never subscribes to `drag`, so it does not
 * re-render per pointer move (the live region is its own small component).
 */
export function DesignZonesPlanToolbar() {
  const { t } = useTranslation();
  const enabled = useEditorStore((s) => s.designZonesEnabled && !s.readOnly);
  const surface = useDesignZoneEdit((s) => s.surface);
  const tool = useDesignZoneEdit((s) => s.tool);
  const points = useDesignZoneEdit((s) => s.points);
  const snapOn = useDesignZoneEdit((s) => s.snapOn);
  const notice = useDesignZoneEdit((s) => s.notice);
  const hasSelection = useDesignZoneEdit((s) => s.selectedId !== null);
  const canUndo = useEditorStore((s) => s.past.length > 0);
  const canRedo = useEditorStore((s) => s.future.length > 0);
  if (!enabled || !surface) return null;
  const ui = useDesignZoneEdit.getState;
  const hint =
    tool === 'rect'
      ? t(points.length ? 'editor.design.hint.rectSecond' : 'editor.design.hint.rect')
      : tool === 'draw'
        ? t('editor.design.hint.draw', { n: points.length })
        : tool === 'split'
          ? t(hasSelection ? 'editor.design.hint.splitZone' : 'editor.design.hint.split')
          : t('editor.design.hint.select');
  return (
    <div className="pointer-events-none absolute inset-x-2 top-2 z-10 flex flex-col gap-2" data-testid="design-zones-toolbar">
      <div className="pointer-events-auto flex flex-wrap items-center gap-2 rounded-2xl bg-ink-50/95 p-2 shadow-[0_6px_18px_rgba(26,23,20,0.16)] backdrop-blur">
        <Button type="button" size="sm" className={btn} variant={snapOn ? 'primary' : 'secondary'} aria-pressed={snapOn} data-testid="zone-snap" onClick={() => ui().toggleSnap()}>
          {t('editor.areaEdit.snap')}
        </Button>
        <Button type="button" size="sm" className={btn} variant="secondary" disabled={!canUndo} data-testid="zone-undo" onClick={() => useEditorStore.getState().undo()}>
          {t('editor.areaEdit.undo')}
        </Button>
        <Button type="button" size="sm" className={btn} variant="secondary" disabled={!canRedo} data-testid="zone-redo" onClick={() => useEditorStore.getState().redo()}>
          {t('editor.areaEdit.redo')}
        </Button>
        {tool === 'draw' && (
          <Button type="button" size="sm" className={btn} disabled={points.length < 3} data-testid="zone-finish-draw" onClick={() => finishDrawing()}>
            {t('editor.design.zone.done')}
          </Button>
        )}
        {tool !== 'select' && (
          <Button type="button" size="sm" className={btn} variant="secondary" data-testid="zone-cancel-tool" onClick={() => ui().setTool('select')}>
            {t('editor.design.zone.cancel')}
          </Button>
        )}
      </div>
      <p className="pointer-events-none self-start rounded-xl bg-ink-50/90 px-3 py-1.5 text-xs text-ink-700" data-testid="zone-hint">
        {hint}
      </p>
      {notice && (
        <p role="alert" className="pointer-events-auto self-start rounded-xl bg-danger-50 px-3 py-1.5 text-xs text-danger-600 shadow" data-testid="zone-notice" data-code={notice.code}>
          {t('editor.areaEdit.reverted', { reason: zoneNoticeText(t, notice) })}
        </p>
      )}
      <ZoneLive />
    </div>
  );
}

/** The `aria-live` readout of the live drag labels, at most 4 Hz (its own component, so the toolbar never re-renders per move). */
function ZoneLive() {
  const { t } = useTranslation();
  const drag = useDesignZoneEdit((s) => s.drag);
  const announce = useDesignZoneEdit((s) => s.announce);
  const text = drag ? zoneDragLines(t, drag).join('. ') : announce;
  const [shown, setShown] = useState('');
  const latest = useRef(text);
  useEffect(() => {
    latest.current = text;
  });
  const active = text !== '';
  useEffect(() => {
    if (!active) {
      const clear = setTimeout(() => setShown(''), 0);
      return () => clearTimeout(clear);
    }
    const first = setTimeout(() => setShown(latest.current), 0);
    const timer = setInterval(() => setShown(latest.current), 250);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
    };
  }, [active]);
  return (
    <span className="sr-only" role="status" aria-live="polite" data-testid="zone-live">
      {shown}
    </span>
  );
}
