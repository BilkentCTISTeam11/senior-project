import { Check, Pencil, Trash2, X } from 'lucide-react';
import { useId, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { RoomZone } from '@keyif/scene-schema';
import { polygonArea } from '@keyif/scene-engine';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { NAME_MAX, ZONE_TYPES } from './zoneEdit';
import type { ZoneEditor } from './useZoneEditor';

const select = 'h-11 w-full rounded-xl border border-ink-200 bg-white px-3 text-[15px] text-ink-950 focus:outline-none focus:ring-2 focus:ring-emerald-500/40 disabled:bg-ink-100';
const input = 'h-11 w-full rounded-xl border border-ink-200 bg-white px-3 text-[15px] text-ink-950 focus:outline-none focus:ring-2 focus:ring-emerald-500/40';

/** The type list of a zone: no TERRACE or GARDEN (`ZONE_TYPES`); a stored type outside it (never expected) is kept as an extra entry. */
function TypeSelect({ value, onChange, disabled, label, testId }: { value: RoomZone['roomType']; onChange: (next: RoomZone['roomType']) => void; disabled?: boolean; label: string; testId?: string }) {
  const { t } = useTranslation();
  return (
    <select aria-label={label} data-testid={testId} className={select} disabled={disabled} value={value ?? ''} onChange={(e) => onChange((e.target.value || null) as RoomZone['roomType'])}>
      <option value="">{t('homes.zones.typeNone')}</option>
      {ZONE_TYPES.map((type) => <option key={type} value={type}>{t(`roomType.${type}`)}</option>)}
    </select>
  );
}

function ZoneRow({ zone, editor, area }: { zone: RoomZone; editor: ZoneEditor; area: string }) {
  const { t } = useTranslation();
  const [renaming, setRenaming] = useState(false);
  const [name, setName] = useState(zone.name);
  const [confirming, setConfirming] = useState(false);
  const id = useId();
  const locked = editor.busy || editor.drawing;
  const merged = zone.id.startsWith('zm_');
  return (
    <li data-testid={`zone-row-${zone.id}`} className="rounded-xl border border-ink-200 bg-white p-2">
      {renaming ? (
        <form
          className="flex items-center gap-1"
          onSubmit={(e) => { e.preventDefault(); editor.rename(zone.id, name); setRenaming(false); }}
        >
          <input aria-label={t('homes.zones.name')} data-testid={`zone-rename-input-${zone.id}`} className={input} value={name} maxLength={NAME_MAX} autoFocus onChange={(e) => setName(e.target.value)} onKeyDown={(e) => { if (e.key === 'Escape') { e.stopPropagation(); setRenaming(false); } }} />
          <Button size="sm" type="submit" aria-label={t('homes.zones.save')} data-testid={`zone-rename-save-${zone.id}`} disabled={locked || name.trim().length === 0}><Check className="size-4" aria-hidden /></Button>
          <Button size="sm" type="button" variant="ghost" aria-label={t('homes.zones.cancel')} onClick={() => { setRenaming(false); setName(zone.name); }}><X className="size-4" aria-hidden /></Button>
        </form>
      ) : (
        <div className="flex items-center justify-between gap-2">
          <div className="min-w-0">
            <p className="truncate text-sm font-medium" data-testid={`zone-name-${zone.id}`}>{zone.name}</p>
            <p className="text-xs text-ink-500">{t('homes.area', { area })}</p>
          </div>
          <div className="flex shrink-0 gap-1">
            <Button size="sm" variant="ghost" aria-label={t('homes.zones.rename', { name: zone.name })} data-testid={`zone-rename-${zone.id}`} disabled={locked} onClick={() => { setName(zone.name); setRenaming(true); }}><Pencil className="size-4" aria-hidden /></Button>
            <Button size="sm" variant="ghost" aria-label={t('homes.zones.delete', { name: zone.name })} data-testid={`zone-delete-${zone.id}`} disabled={locked} onClick={() => setConfirming(true)}><Trash2 className="size-4" aria-hidden /></Button>
          </div>
        </div>
      )}
      <div className="mt-1">
        <TypeSelect label={t('homes.zones.typeOf', { name: zone.name })} testId={`zone-type-${zone.id}`} value={zone.roomType} disabled={locked} onChange={(next) => editor.retype(zone.id, next)} />
      </div>
      {confirming && (
        <div role="alertdialog" aria-labelledby={`${id}-confirm`} data-testid={`zone-confirm-${zone.id}`} className="mt-2 rounded-lg bg-danger-600/10 p-2 text-sm">
          <p id={`${id}-confirm`}>{t('homes.zones.confirmDelete', { name: zone.name })}{merged ? ` ${t('homes.zones.mergedNote')}` : ''}</p>
          <div className="mt-2 flex gap-2">
            <Button size="sm" variant="danger" data-testid={`zone-confirm-yes-${zone.id}`} disabled={editor.busy} onClick={() => { setConfirming(false); editor.remove(zone.id); }}>{t('homes.zones.deleteYes')}</Button>
            <Button size="sm" variant="secondary" onClick={() => setConfirming(false)}>{t('homes.zones.cancel')}</Button>
          </div>
        </div>
      )}
    </li>
  );
}

/** P3-4 S6: "Bölgeler": the zones of the selected room, and the two ways to make one (a line across the room, an outline inside it). */
export function ZonePanel({ editor }: { editor: ZoneEditor }) {
  const { t, i18n } = useTranslation();
  const fmt = (n: number) => new Intl.NumberFormat(i18n.resolvedLanguage ?? 'tr', { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(n);
  const full = editor.zones.length >= 8;
  const cut = editor.mode === 'cut';
  const failing = editor.preview && !editor.preview.ok ? editor.preview.key : null;
  const shown = editor.error ?? failing;
  const sideCount = cut ? 2 : 1;
  return (
    <section data-testid="zone-panel" aria-label={t('homes.zones.title')} className="mt-4 border-t border-ink-200 pt-3">
      <h3 className="text-sm font-semibold">{t('homes.zones.title')}</h3>
      {!editor.available ? (
        <p className="mt-1 text-xs text-ink-500" data-testid="zone-unavailable">{t('homes.zones.unavailable')}</p>
      ) : !editor.drawing && (
        <>
          <p className="mt-1 text-xs text-ink-500">{t('homes.zones.hint')}</p>
          <div className="mt-2 flex flex-wrap gap-2">
            <Button size="sm" variant="secondary" data-testid="zone-start-cut" disabled={!editor.canDraw || editor.busy || full} onClick={() => editor.start('cut')}>{t('homes.zones.cut')}</Button>
            <Button size="sm" variant="secondary" data-testid="zone-start-area" disabled={!editor.canDraw || editor.busy || full} onClick={() => editor.start('area')}>{t('homes.zones.area')}</Button>
          </div>
          {!editor.canDraw && <p className="mt-1 text-xs text-ink-500" data-testid="zone-plan-only">{t('homes.zones.planOnly')}</p>}
          {full && <p className="mt-1 text-xs text-ink-500">{t('homes.zones.error.limit')}</p>}
        </>
      )}
      {editor.drawing && !editor.naming && (
        <div className="mt-2 space-y-2" data-testid="zone-drawing">
          <p className="text-sm" role="status">
            {cut ? t(editor.pointCount === 0 ? 'homes.zones.cutFirst' : 'homes.zones.cutSecond') : t('homes.zones.areaPoints', { count: editor.pointCount })}
          </p>
          <div className="flex gap-2">
            {!cut && <Button size="sm" data-testid="zone-close-area" disabled={editor.pointCount < 3} onClick={editor.closeArea}>{t('homes.zones.closeArea')}</Button>}
            <Button size="sm" variant="secondary" data-testid="zone-cancel" onClick={editor.cancel}>{t('homes.zones.cancel')}</Button>
          </div>
          <p className="text-xs text-ink-500">{t('homes.zones.escape')}</p>
        </div>
      )}
      {editor.drawing && editor.naming && (
        <form className="mt-2 space-y-3" data-testid="zone-form" onSubmit={(e) => { e.preventDefault(); if (editor.ready) editor.save(); }}>
          {Array.from({ length: sideCount }, (_, i) => (
            <fieldset key={i} className="space-y-1">
              <legend className="text-sm font-medium">{cut ? t('homes.zones.sideN', { n: i + 1 }) : t('homes.zones.newZone')}</legend>
              <input
                aria-label={cut ? t('homes.zones.sideName', { n: i + 1 }) : t('homes.zones.name')}
                data-testid={`zone-side-name-${i}`}
                className={input}
                value={editor.sides[i as 0 | 1].name}
                maxLength={NAME_MAX}
                autoFocus={i === 0}
                onChange={(e) => editor.setSide(i as 0 | 1, { name: e.target.value })}
              />
              <TypeSelect label={cut ? t('homes.zones.sideType', { n: i + 1 }) : t('homes.zones.type')} testId={`zone-side-type-${i}`} value={editor.sides[i as 0 | 1].roomType} onChange={(next) => editor.setSide(i as 0 | 1, { roomType: next })} />
            </fieldset>
          ))}
          {cut && <p className="text-xs text-ink-500">{t('homes.zones.sideBlank')}</p>}
          {editor.preview?.ok && (
            <ul className="text-xs text-ink-700" data-testid="zone-preview">
              {editor.preview.added.map((z) => <li key={z.id}>{z.name}: {t('homes.area', { area: fmt(polygonArea(z.polygon)) })}</li>)}
            </ul>
          )}
          <div className="flex gap-2">
            <Button size="sm" type="submit" data-testid="zone-save" disabled={!editor.ready || editor.busy}>{t('homes.zones.save')}</Button>
            <Button size="sm" type="button" variant="secondary" data-testid="zone-cancel" disabled={editor.busy} onClick={editor.cancel}>{t('homes.zones.cancel')}</Button>
          </div>
        </form>
      )}
      {shown && (shown !== 'name' || editor.error === 'name') && (
        <Alert tone={shown === 'changed' ? 'warning' : 'danger'} className="mt-2">
          <span data-testid="zone-error" data-code={shown}>{t(`homes.zones.error.${shown}`)}</span>
        </Alert>
      )}
      {editor.zones.length > 0 ? (
        <ul className="mt-2 space-y-2" data-testid="zone-list">
          {editor.zones.map((zone) => <ZoneRow key={`${zone.id}:${zone.name}`} zone={zone} editor={editor} area={fmt(polygonArea(zone.polygon))} />)}
        </ul>
      ) : (
        editor.available && !editor.drawing && <p className="mt-2 text-xs text-ink-500">{t('homes.zones.none')}</p>
      )}
    </section>
  );
}
