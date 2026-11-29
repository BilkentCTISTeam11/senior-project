/**
 * CV3-09w — the creation flow's width choice (step 2): how much of the picked wall the new run covers. "Tüm duvar" fills the free wall;
 * a chosen width (a stepper over the widths the template can build, in centimetres) covers that much, at the Sol / Orta / Sağ of the wall
 * (seen from inside, facing it); the free space is said in centimetres. Two or three walls (L / U) always use all their walls.
 * View only: the draft is the caller's, the plan is the engine's (`planStorage`'s `span`).
 */
import { useId } from 'react';
import { useTranslation } from 'react-i18next';
import type { StorageAlign } from '@keyif/scene-engine';
import { cn } from '../lib/cn';
import { ChipRadios, PRESS } from './KitchenControls';
import { stepWidth, type StorageSpanChoice } from './storage';

const cmOf = (m: number) => Math.round(m * 100);
const BUTTON = cn('h-11 min-w-11 rounded-full border border-ink-200 px-3 text-[13px] font-medium disabled:opacity-40', PRESS);
const ALIGNS: StorageAlign[] = ['left', 'center', 'right'];

export interface StorageWidthPickerProps {
  /** Two or three walls picked: no choice, a note. */
  multi: boolean;
  span: StorageSpanChoice | undefined;
  /** The widths the preset can build on this wall (ascending), and the wall's free width in metres (null while unknown). */
  widths: readonly number[];
  free: number | null;
  /** What the plan builds now (metres), for the "free space" line. */
  built: number | null;
  /** The width a tap on the chosen-width chip starts from (the family's standard, snapped). */
  standard: number | null;
  /** Bölüm counts the chosen width can be built from (each with its bölüm width, metres) and the count the plan builds now. */
  counts: readonly { count: number; width: number }[];
  count: number | null;
  onChange: (span: StorageSpanChoice) => void;
}

export function StorageWidthPicker({ multi, span, widths, free, built, standard, counts, count, onChange }: StorageWidthPickerProps) {
  const { t } = useTranslation();
  const countId = useId();
  if (multi)
    return (
      <fieldset className="mt-4" data-testid="storage-width">
        <legend className="mb-1.5 text-[13px] font-semibold text-ink-950">{t('editor.storage.flow.width.title')}</legend>
        <p className="text-[13px] text-ink-700" data-testid="storage-width-multi">
          {t('editor.storage.flow.width.multi')}
        </p>
      </fieldset>
    );
  if (!span) return null;
  const whole = span.width === 'wall';
  const width = span.width === 'wall' ? null : span.width;
  const align = span.align;
  const idx = width === null ? -1 : widths.findIndex((w) => Math.abs(w - width) < 1e-6);
  const set = (next: number) => onChange({ ...span, width: next });
  const left = free !== null && built !== null ? Math.max(0, cmOf(free) - cmOf(built)) : null;
  const customLabel = width !== null ? t('editor.storage.flow.width.chosen', { cm: cmOf(width) }) : standard !== null ? t('editor.storage.flow.width.chosen', { cm: cmOf(standard) }) : '…';
  return (
    <fieldset className="mt-4" data-testid="storage-width">
      <legend className="mb-1.5 text-[13px] font-semibold text-ink-950">{t('editor.storage.flow.width.title')}</legend>
      <ChipRadios<string>
        value={whole ? 'wall' : 'chosen'}
        onChange={(v) => {
          if (v === 'wall') onChange({ width: 'wall', align });
          else if (standard !== null) set(standard);
        }}
        options={[
          { value: 'wall', label: t('editor.storage.flow.width.wall') },
          { value: 'chosen', label: customLabel, disabled: width === null && standard === null ? t('editor.storage.flow.width.title') : null },
        ]}
        hideReasons
      />
      {width !== null && (
        <>
          <div className="mt-2 flex items-center gap-1.5" role="group" aria-label={t('editor.storage.flow.width.stepperLabel')} data-testid="storage-width-stepper">
            <button type="button" className={BUTTON} aria-label={t('editor.storage.flow.width.dec10')} disabled={idx === 0} onClick={() => set(stepWidth(widths, width, -0.1))} data-testid="storage-width-dec10">
              <span aria-hidden>−10</span>
            </button>
            <button type="button" className={BUTTON} aria-label={t('editor.storage.flow.width.dec1')} disabled={idx === 0} onClick={() => set(stepWidth(widths, width, -0.01))} data-testid="storage-width-dec1">
              <span aria-hidden>−1</span>
            </button>
            <span className="min-w-16 text-center text-[14px] font-semibold tabular-nums" aria-live="polite" data-testid="storage-width-value">
              {t('editor.storage.flow.width.value', { cm: cmOf(width) })}
            </span>
            <button type="button" className={BUTTON} aria-label={t('editor.storage.flow.width.inc1')} disabled={idx === widths.length - 1} onClick={() => set(stepWidth(widths, width, 0.01))} data-testid="storage-width-inc1">
              <span aria-hidden>+1</span>
            </button>
            <button type="button" className={BUTTON} aria-label={t('editor.storage.flow.width.inc10')} disabled={idx === widths.length - 1} onClick={() => set(stepWidth(widths, width, 0.1))} data-testid="storage-width-inc10">
              <span aria-hidden>+10</span>
            </button>
          </div>
          {counts.length > 1 && (
            <div className="mt-2" data-testid="storage-count">
              <p id={countId} className="mb-1 text-xs font-medium text-ink-700" data-testid="storage-count-label">
                {t('editor.storage.flow.width.countLabel')}
              </p>
              <ChipRadios<string>
                labelledBy={countId}
                value={count === null ? null : String(count)}
                onChange={(v) => onChange({ ...span, count: Number(v) })}
                options={counts.map((c) => ({ value: String(c.count), label: t('editor.storage.flow.width.countChip', { count: c.count, cm: cmOf(c.width) }) }))}
              />
            </div>
          )}
          <div className="mt-2" data-testid="storage-align">
            <ChipRadios<StorageAlign>
              label={t('editor.storage.flow.width.alignLabel')}
              value={align}
              onChange={(a) => onChange({ ...span, align: a })}
              options={ALIGNS.map((a) => ({ value: a, label: t(`editor.storage.flow.width.${a}`) }))}
            />
          </div>
        </>
      )}
      <p className="mt-1 text-xs text-ink-700" data-testid="storage-width-free">
        {whole || left === 0 ? t('editor.storage.flow.width.full') : left !== null ? t('editor.storage.flow.width.free', { cm: left }) : ''}
      </p>
    </fieldset>
  );
}
