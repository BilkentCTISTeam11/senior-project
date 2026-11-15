import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { CEILING_OPENING_LIMITS, type CeilingOpening } from '@keyif/scene-schema';
import { cn } from '../../lib/cn';
import { Button } from '../../components/ui/Button';
import { useEditorStore } from '../editor.store';
import { Sheet } from '../sheets/Sheet';
import { useDesignZoneEdit } from '../designZones/designZones.store';
import {
  addToolAvailable,
  alignOpening,
  deleteOpening,
  openingsOf,
  rotateOpening,
  setOpeningSize,
  setSplay,
  setWellDepth,
} from './designOpeningActions';
import { useDesignOpeningEdit } from './designOpenings.store';
import { openingNoticeText } from './openingText';
import { layerIssueText } from '../designZones/zoneText';

const btn = 'min-h-11 min-w-11';
const cm = (m: number) => Math.round(m * 100);

/** A typed cm field: commits on Enter / blur through its action (the store's own refusal text shows on a bad value); re-seeds from the opening. */
function CmField({ label, value, testid, onCommit }: { label: string; value: number; testid: string; onCommit: (cm: number) => void }) {
  // The text re-seeds whenever the stored value changes (set during render, not in an effect).
  const [draft, setDraft] = useState({ of: value, text: String(value) });
  if (draft.of !== value) setDraft({ of: value, text: String(value) });
  const text = draft.text;
  const setText = (next: string) => setDraft({ of: value, text: next });
  const commit = () => {
    const n = Number(text.replace(',', '.'));
    if (text.trim() === '' || n === value) return setText(String(value));
    onCommit(n);
    setText(String(value));
  };
  return (
    <label className="flex min-w-[7rem] flex-1 flex-col gap-1 text-xs text-ink-700">
      {label}
      <input data-testid={testid} type="number" inputMode="decimal" className="min-h-11 rounded-xl border border-ink-200 bg-white px-3 text-sm" value={text} onChange={(e) => setText(e.target.value)} onBlur={commit} onKeyDown={(e) => e.key === 'Enter' && commit()} />
    </label>
  );
}

/**
 * LV-8g-2 (spec §4.5): the "Işıklık" panel. "Işıklık ekle" arms the plan tool (greyed out, with the reason, when the API says the ceiling is covered), the
 * list shows the room's skylights, and the selected one has typed width and depth (cm), well height and splay, 15 degree turns, "Duvara hizala", delete.
 * The glass is the generic pane and is not priced until the catalogue binding (8g-3). Every field is one scene `commit()`; the engine's refusal shows in words.
 */
export function DesignOpeningsPanel() {
  const { t } = useTranslation();
  const enabled = useEditorStore((s) => s.designOpeningsEnabled && !s.readOnly);
  const open = useDesignOpeningEdit((s) => s.open);
  const layer = useEditorStore((s) => s.scene?.designZones);
  const exposure = useEditorStore((s) => s.ceilingExposure);
  const validation = useEditorStore((s) => s.validation);
  const selectedId = useDesignOpeningEdit((s) => s.selectedId);
  const tool = useDesignOpeningEdit((s) => s.tool);
  const notice = useDesignOpeningEdit((s) => s.notice);
  const announce = useDesignOpeningEdit((s) => s.announce);
  const snapOn = useDesignZoneEdit((s) => s.snapOn);
  const canUndo = useEditorStore((s) => s.past.length > 0);
  const canRedo = useEditorStore((s) => s.future.length > 0);
  const openings = useMemo(() => openingsOf(layer ?? []), [layer]);
  const selected = openings.find((o) => o.id === selectedId) as (CeilingOpening & { splay?: number }) | undefined;
  if (!enabled || !open) return null;
  const ui = useDesignOpeningEdit.getState;
  const canAdd = addToolAvailable(exposure);
  const atCap = openings.length >= 8;
  // The editor validation's own rules about the selected opening (items near it, a stair, size of a bound product), shown in red under it.
  const issues = (validation?.issues ?? []).filter((i) => i.code.startsWith('CEILING_OPENING') && selected && (i.details?.zoneId === selected.id || (i.details as { otherZoneId?: string } | undefined)?.otherZoneId === selected.id));
  const L = CEILING_OPENING_LIMITS;
  return (
    <Sheet title={t('editor.design.skylight.title')} onClose={() => ui().close()} id="design-openings-panel">
      <div data-testid="design-openings-panel" className="space-y-4">
        <div role="group" aria-label={t('editor.design.skylight.add')} className="flex flex-wrap gap-2">
          <Button type="button" size="sm" className={btn} variant={tool === 'add' ? 'primary' : 'secondary'} aria-pressed={tool === 'add'} disabled={!canAdd || atCap} aria-describedby={!canAdd ? 'skylight-covered' : undefined} data-testid="opening-tool-add" onClick={() => ui().setTool(tool === 'add' ? 'select' : 'add')}>
            {t('editor.design.skylight.add')}
          </Button>
          <Button type="button" size="sm" className={btn} variant={snapOn ? 'primary' : 'secondary'} aria-pressed={snapOn} data-testid="opening-snap" onClick={() => useDesignZoneEdit.getState().toggleSnap()}>
            {t('editor.areaEdit.snap')}
          </Button>
          <Button type="button" size="sm" className={btn} variant="secondary" disabled={!canUndo} data-testid="opening-undo" onClick={() => useEditorStore.getState().undo()}>
            {t('editor.areaEdit.undo')}
          </Button>
          <Button type="button" size="sm" className={btn} variant="secondary" disabled={!canRedo} data-testid="opening-redo" onClick={() => useEditorStore.getState().redo()}>
            {t('editor.areaEdit.redo')}
          </Button>
        </div>
        {!canAdd && (
          <p id="skylight-covered" role="status" data-testid="skylight-covered" className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800">
            {t(exposure === 'COVERED' ? 'editor.issues.CEILING_OPENING_NOT_TOP_STOREY' : 'editor.issues.CEILING_OPENING_TOP_UNKNOWN')}
          </p>
        )}
        {exposure === 'UNKNOWN' && (
          <p role="status" data-testid="skylight-unknown" className="rounded-xl bg-amber-50 px-3 py-2 text-xs text-amber-800">
            {t('editor.issues.CEILING_OPENING_TOP_UNKNOWN')}
          </p>
        )}
        {atCap && <p className="text-xs text-ink-500">{t('editor.design.skylight.cap')}</p>}

        {openings.length === 0 ? (
          <p className="text-xs text-ink-500" data-testid="skylight-empty">{t('editor.design.skylight.empty')}</p>
        ) : (
          <ul className="space-y-1.5" aria-label={t('editor.design.skylight.list')}>
            {openings.map((o, i) => (
              <li key={o.id}>
                <button type="button" data-testid="opening-row" data-zone-id={o.id} aria-pressed={o.id === selectedId} onClick={() => ui().select(o.id === selectedId ? null : o.id)} className={cn('flex min-h-11 w-full items-center gap-3 rounded-xl bg-white px-3 text-left text-sm ring-2', o.id === selectedId ? 'ring-emerald-500' : 'ring-ink-200')}>
                  <span className="min-w-0 flex-1 truncate">{o.name ?? t('editor.design.skylight.defaultName', { n: i + 1 })}</span>
                  <span className="shrink-0 rounded-full bg-ink-100 px-2 py-0.5 text-[11px] text-ink-600">{t('editor.design.zone.badge')}</span>
                  <span className="shrink-0 text-xs text-ink-500">{cm(o.width)}×{cm(o.depth)} cm</span>
                </button>
              </li>
            ))}
          </ul>
        )}

        {notice && (
          <p role="alert" data-testid="opening-panel-notice" data-code={notice.code} className="rounded-xl bg-danger-50 px-3 py-2 text-xs text-danger-600">
            {openingNoticeText(t, notice)}
          </p>
        )}

        {selected && (
          <section key={selected.id} aria-label={t('editor.design.skylight.details')} data-testid="opening-details" className="space-y-3 rounded-2xl bg-ink-50 p-3">
            <h3 className="text-sm font-medium">{t('editor.design.skylight.details')}</h3>
            <div className="flex flex-wrap gap-2">
              <CmField label={t('editor.design.skylight.width')} value={cm(selected.width)} testid="opening-width" onCommit={(v) => setOpeningSize(selected.id, v, cm(selected.depth))} />
              <CmField label={t('editor.design.skylight.depth')} value={cm(selected.depth)} testid="opening-depth" onCommit={(v) => setOpeningSize(selected.id, cm(selected.width), v)} />
            </div>
            <p className="text-xs text-ink-500">{t('editor.design.skylight.sizeRange', { min: Math.round(L.minSide * 100), max: Math.round(L.maxSide * 100) })}</p>
            <div className="flex flex-wrap gap-2">
              <CmField label={t('editor.design.skylight.well')} value={cm(selected.wellDepth)} testid="opening-well" onCommit={(v) => setWellDepth(selected.id, v)} />
              <CmField label={t('editor.design.skylight.splay')} value={cm(selected.splay ?? 0)} testid="opening-splay" onCommit={(v) => setSplay(selected.id, v)} />
            </div>
            <div role="group" aria-label={t('editor.design.skylight.rotate')} className="flex flex-wrap gap-2">
              <Button type="button" size="sm" className={btn} variant="secondary" data-testid="opening-rot-minus" onClick={() => rotateOpening(selected.id, -15)}>
                −15°
              </Button>
              <Button type="button" size="sm" className={btn} variant="secondary" data-testid="opening-rot-plus" onClick={() => rotateOpening(selected.id, 15)}>
                +15°
              </Button>
              <Button type="button" size="sm" className={btn} variant="secondary" data-testid="opening-align" onClick={() => alignOpening(selected.id)}>
                {t('editor.design.skylight.align')}
              </Button>
              <Button type="button" size="sm" className={btn} variant="secondary" data-testid="opening-delete" onClick={() => deleteOpening(selected.id)}>
                {t('editor.design.skylight.delete')}
              </Button>
            </div>
            <p className="text-xs text-ink-600" data-testid="opening-unpriced">{t('editor.design.skylight.unpriced')}</p>
            {issues.map((issue, i) => (
              <p key={i} role="alert" data-testid="opening-issue" data-code={issue.code} className="rounded-xl bg-danger-50 px-3 py-2 text-xs text-danger-600">
                {layerIssueText(t, issue.code, issue.details, issue.message)}
              </p>
            ))}
          </section>
        )}
        <p className="sr-only" role="status" aria-live="polite" data-testid="opening-announce">
          {announce}
        </p>
      </div>
    </Sheet>
  );
}
