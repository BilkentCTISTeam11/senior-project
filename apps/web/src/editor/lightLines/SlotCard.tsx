import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LIGHT_LINE_LIMITS, type LightLine, type Vec2 } from '@keyif/scene-schema';
import { cn } from '../../lib/cn';
import { useEditorStore } from '../editor.store';
import { ChipRadios, PRESS } from '../KitchenControls';
import { KitchenPlanPicker } from '../KitchenPlanPicker';
import { alignEnd, createSlot, lineCap, removeLine, setSlot, SLOT_WIDTHS, wallDistance, type LineNotice, type SlotSpec } from './lightLineActions';
import { addClass, CapHint, cardClass, chipClass, dangerClass, primaryClass, Refusal, secondaryClass } from './lineParts';

type Slot = LightLine & { host: Extract<LightLine['host'], { kind: 'CEILING' }> };
const isSlot = (line: LightLine): line is Slot => line.type === 'SLOT' && line.host.kind === 'CEILING';
const specOf = (line: Slot): SlotSpec => ({ a: line.host.a, b: line.host.b, width: line.width ?? SLOT_WIDTHS[1] });
const cmOf = (m: number) => Math.round(m * 100);

/** CV3-11 §9 S6: the ceiling slots: two taps on the plan (A then B) and a width; a stored one is re-drawn, re-sized or removed. */
export function SlotCard({ all, issueOf }: { all: LightLine[]; issueOf: (id: string) => LineNotice | null }) {
  const { t, i18n } = useTranslation();
  const polygon = useEditorStore((s) => s.room?.floorPolygon);
  const [openId, setOpenId] = useState<string | null>(null);
  const [drawing, setDrawing] = useState(false);
  const [start, setStart] = useState<Vec2 | null>(null);
  const [hover, setHover] = useState<Vec2 | null>(null);
  const [width, setWidth] = useState<number>(SLOT_WIDTHS[1]);
  const [draft, setDraft] = useState<SlotSpec | null>(null);
  const [notice, setNotice] = useState<LineNotice | null>(null);
  const lines = all.filter(isSlot);
  const open = lines.find((l) => l.id === openId);
  const spec = openId && !open ? null : (draft ?? (open ? specOf(open) : null));
  // An undo during a re-draw leaves nothing to re-draw.
  const picking = drawing && !(openId && !open);
  const cap = lineCap(all, 'SLOT');
  const metres = (a: Vec2, b: Vec2) => Math.hypot(b[0] - a[0], b[1] - a[1]).toLocaleString(i18n.language.startsWith('tr') ? 'tr-TR' : 'en-GB', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

  // The phone sheet shows little at once: the whole plan comes into view when drawing starts.
  const pickRef = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (picking) pickRef.current?.scrollIntoView?.({ block: 'nearest' });
  }, [picking]);

  const reset = (next: string | null) => {
    setOpenId(next);
    setDrawing(false);
    setStart(null);
    setHover(null);
    setDraft(null);
    setNotice(null);
  };
  /** A refused edit of the open slot stays as a draft for "Uygula". */
  const save = (next: SlotSpec) => {
    if (!open) return;
    const refused = setSlot(open.id, next);
    setNotice(refused);
    setDraft(refused ? next : null);
  };
  const onPoint = (p: Vec2) => {
    if (!polygon) return;
    const end = start ? alignEnd(start, p) : p;
    setHover(end);
    if (wallDistance(end, polygon) < LIGHT_LINE_LIMITS.wallClearance - 1e-6) return setNotice({ code: 'LIGHT_LINE_AT_WALL' });
    setNotice(null);
    if (!start) return setStart(end);
    setStart(null);
    const next: SlotSpec = { a: start, b: end, width: spec?.width ?? width };
    if (open) {
      setDrawing(false);
      return save(next);
    }
    const made = createSlot(next);
    if ('id' in made) return reset(made.id);
    setNotice(made.notice);
  };
  const widthChips = (value: number, onChange: (width: number) => void) => (
    <ChipRadios
      labelledBy="light-lines-width"
      value={String(cmOf(value))}
      options={[...new Set([...SLOT_WIDTHS, ...(spec ? [spec.width] : [])])].sort((a, b) => a - b).map((w) => ({ value: String(cmOf(w)), label: t('editor.wallTool.cm', { cm: cmOf(w) }) }))}
      onChange={(cm) => onChange(Number(cm) / 100)}
    />
  );
  const shown = notice ?? (open && !draft && !picking ? issueOf(open.id) : null);
  const away = hover && polygon ? wallDistance(hover, polygon) : null;

  return (
    <div className={cardClass} data-testid="light-lines-slot">
      <p className="text-sm font-medium">{t('editor.lightLines.type.SLOT')}</p>
      <span id="light-lines-width" className="sr-only">
        {t('editor.lightLines.width')}
      </span>
      {lines.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {lines.map((line, i) => (
            <button key={line.id} type="button" aria-pressed={line.id === open?.id} data-testid={`light-lines-slot-${i + 1}`} onClick={() => reset(line.id === open?.id ? null : line.id)} className={chipClass(line.id === open?.id)}>
              {t('editor.lightLines.slot.chip', { n: i + 1, length: metres(line.host.a, line.host.b), width: cmOf(specOf(line).width) })}
            </button>
          ))}
        </div>
      )}
      {picking ? (
        <div ref={pickRef} className="mt-2" data-testid="light-lines-slot-pick">
          {!open && widthChips(width, setWidth)}
          <p className="my-2 text-xs text-ink-700">{t('editor.lightLines.slotHint')}</p>
          <KitchenPlanPicker
            picks={[]}
            onToggle={() => {}}
            line={{
              clearance: LIGHT_LINE_LIMITS.wallClearance,
              segments: lines.filter((l) => l.id !== open?.id).map((l) => ({ a: l.host.a, b: l.host.b })),
              start,
              hover,
              onPoint,
              onHover: (p) => setHover(p && start ? alignEnd(start, p) : p),
            }}
          />
          <p className={cn('mt-1 text-xs tabular-nums', away !== null && away < LIGHT_LINE_LIMITS.wallClearance ? 'text-danger-600' : 'text-ink-700')} data-testid="light-lines-slot-readout" aria-live="polite">
            {t(`editor.lightLines.slot.${start ? 'pickB' : 'pickA'}`)}
            {away !== null && ` · ${t('editor.lightLines.slot.fromWall', { cm: Math.max(0, cmOf(away)) })}`}
            {start && hover && (hover[0] !== start[0] || hover[1] !== start[1]) && ` · ${metres(start, hover)} m`}
          </p>
          <button type="button" onClick={() => reset(openId)} className={cn('mt-2', secondaryClass, PRESS)}>
            {t('editor.lightLines.gap.cancel')}
          </button>
        </div>
      ) : (
        <>
          <button
            type="button"
            data-testid="light-lines-slot-new"
            disabled={cap !== null}
            onClick={() => {
              reset(null);
              setDrawing(true);
            }}
            className={cn(addClass, PRESS)}
          >
            + {t('editor.lightLines.slot.new')}
          </button>
          <CapHint cap={cap} />
        </>
      )}
      <Refusal notice={shown} />
      {spec && open && !picking && (
        <div className="mt-2 space-y-1.5 rounded-xl bg-ink-50 p-2" data-testid="light-lines-slot-open">
          <p className="text-[13px] text-ink-950">{t('editor.lightLines.slot.length', { length: metres(spec.a, spec.b) })}</p>
          {widthChips(spec.width, (w) => {
            const next = { ...spec, width: w };
            if (!draft) return save(next);
            setDraft(next);
            setNotice(null);
          })}
          <button
            type="button"
            data-testid="light-lines-slot-redraw"
            onClick={() => {
              setNotice(null);
              setHover(null);
              setDrawing(true);
            }}
            className={cn(secondaryClass, 'bg-white', PRESS)}
          >
            {t('editor.lightLines.slot.redraw')}
          </button>
          {draft && (
            <button type="button" data-testid="light-lines-slot-apply" onClick={() => save(draft)} className={cn(primaryClass, PRESS)}>
              {t('editor.lightLines.apply')}
            </button>
          )}
          <button
            type="button"
            data-testid="light-lines-slot-remove"
            onClick={() => {
              removeLine(open.id);
              reset(null);
            }}
            className={cn(dangerClass, PRESS)}
          >
            {t('editor.lightLines.remove')}
          </button>
        </div>
      )}
    </div>
  );
}
