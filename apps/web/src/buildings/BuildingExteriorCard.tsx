import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { BuildingFacadeBody } from '@keyif/scene-engine';
import type { BuildingExterior, ExteriorDoorAnswer, ExteriorRoofType } from '@keyif/scene-schema';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Field } from '../components/ui/Field';
import { cn } from '../lib/cn';
import type { BuildingExteriorModel } from './buildingExteriorModel';
import {
  DEFAULT_ROOF_TYPE, FLOOR_RANGE, parseDecimal, PITCH_RANGE, ROOF_TYPES, setDoorAnswer, setDoorsDefault, setEntrance, setFloorAboveGround, setPitch, setRoofType, setWallThickness, WALL_RANGE,
} from './buildingExteriorDraft';
import type { BuildingLevel } from './buildings.api';

/**
 * P3-8e S5: the "Dış görünüm" card of the building page (mirrors the home's `ExteriorCard`; owner answers 2026-11-16): the roof (default Kırma / HIP) and its
 * pitch, the one wall thickness, the height above the ground, the doors that open to an unscanned outside (asked per door: balcony / unscanned room /
 * exterior door, plus ONE button that makes every unanswered door a balcony guard) and the entrance (marked by tapping the 3D view; until marked no door
 * and no road are drawn). Edits are a DRAFT the host previews live in the 3D view; Save sends ONE PATCH with the whole object (`BuildingExteriorHost`).
 * Display only and approximate: the label says so. Imports nothing from three.js (the building page's chunk stays light).
 */

type NumberKey = 'pitch' | 'wall' | 'floor';
const RANGES = { pitch: PITCH_RANGE, wall: WALL_RANGE, floor: FLOOR_RANGE } as const;
const DOOR_ANSWERS: readonly ExteriorDoorAnswer[] = ['BALCONY', 'UNSCANNED_ROOM', 'EXTERIOR_DOOR'];
/** The engine's default wall (a documented estimate) and the usual pitches, for the placeholders. */
const WALL_DEFAULT = 0.3;
const choice = 'inline-flex min-h-11 items-center rounded-full border px-3 text-sm font-medium focus-visible:outline-2 focus-visible:outline-emerald-600';
const choiceState = (on: boolean) => (on ? 'border-emerald-600 bg-emerald-50 text-ink-950' : 'border-ink-200 bg-white text-ink-950 hover:bg-ink-100');

export interface DoorRow {
  openingId: string;
  levelId: string;
  width: number;
  /** The user's own answer for this door; the bulk answer is applied on top by the card. */
  answer: ExteriorDoorAnswer | null;
}

/**
 * The doors the card lists: the ones the engine asks about (undecided whatever the bulk answer says) and the ones the user already answered here. A door a
 * unit's own home answered is not asked again; a stale answer is not a row. Sorted by level (bottom to top) then opening id, so answering never reorders.
 */
export function doorRows(model: BuildingExteriorModel | null, facade: BuildingFacadeBody | undefined, exterior: BuildingExterior | null, levelOrder: readonly string[]): DoorRow[] {
  if (!model) return [];
  const answers = exterior?.doors ?? {};
  const stale = new Set(model.result.staleDoorAnswers);
  const rows = new Map<string, DoorRow>();
  for (const d of model.askedDoors) rows.set(d.openingId, { openingId: d.openingId, levelId: d.levelId, width: d.width, answer: answers[d.openingId] ?? null });
  if (facade) {
    const wanted = new Set(Object.keys(answers).filter((k) => !stale.has(k) && !rows.has(k)));
    if (wanted.size > 0) {
      for (const unit of facade.units) {
        const levelOf = new Map(unit.homeLevels.map((l) => [l.id, l.buildingLevelId]));
        for (const room of unit.rooms) for (const op of room.openings) {
          if (wanted.has(op.id)) rows.set(op.id, { openingId: op.id, levelId: levelOf.get(room.homeLevelId) ?? '', width: op.width, answer: answers[op.id] ?? null });
        }
      }
    }
  }
  const at = (id: string) => { const i = levelOrder.indexOf(id); return i < 0 ? 1e6 : i; };
  return [...rows.values()].sort((a, b) => at(a.levelId) - at(b.levelId) || (a.openingId < b.openingId ? -1 : 1));
}

export interface BuildingExteriorCardProps {
  levels: readonly BuildingLevel[];
  facade: BuildingFacadeBody | undefined;
  facadeState: 'loading' | 'error' | 'ready';
  onRetry: () => void;
  model: BuildingExteriorModel | null;
  /** The draft, else the saved settings. */
  value: BuildingExterior | null;
  dirty: boolean;
  hasSaved: boolean;
  busy: boolean;
  message: { tone: 'danger' | 'success'; text: string; testid?: string } | null;
  marking: boolean;
  onMarking: (on: boolean) => void;
  onEdit: (next: BuildingExterior) => void;
  onSave: () => void;
  onDiscard: () => void;
  onReset: () => void;
}

export function BuildingExteriorCard(p: BuildingExteriorCardProps) {
  const { t, i18n } = useTranslation();
  const lang = i18n.resolvedLanguage ?? 'tr';
  const num = (n: number, digits = 2) => new Intl.NumberFormat(lang, { maximumFractionDigits: digits }).format(n);
  const metres = (n: number) => new Intl.NumberFormat(lang, { minimumFractionDigits: 2, maximumFractionDigits: 2 }).format(n);
  const { value, model } = p;
  const [typed, setTyped] = useState<Partial<Record<NumberKey, string>>>({});
  const [confirmReset, setConfirmReset] = useState(false);

  const levelOrder = useMemo(() => [...p.levels].sort((a, b) => a.sortOrder - b.sortOrder || a.elevation - b.elevation).map((l) => l.id), [p.levels]);
  const levelName = (id: string) => p.levels.find((l) => l.id === id)?.name ?? '';
  const rows = useMemo(() => doorRows(model, p.facade, value, levelOrder), [model, p.facade, value, levelOrder]);
  const bulk = value?.doorsDefault === 'BALCONY';
  const pending = rows.filter((r) => r.answer === null && !bulk).length;

  const roofType: ExteriorRoofType = value?.roof?.type ?? DEFAULT_ROOF_TYPE;
  const pitched = roofType !== 'FLAT';
  const shown: NumberKey[] = pitched ? ['pitch', 'wall', 'floor'] : ['wall', 'floor'];
  const current = (key: NumberKey): number | undefined => (key === 'pitch' ? value?.roof?.pitchDeg : key === 'wall' ? value?.wallThickness : value?.ground?.floorAboveGround);
  const textOf = (key: NumberKey) => typed[key] ?? (current(key) === undefined ? '' : num(current(key)!));
  const errorOf = (key: NumberKey): string | undefined => {
    const parsed = parseDecimal(textOf(key));
    const [lo, hi] = RANGES[key];
    return parsed === 'invalid' || (parsed !== null && (parsed < lo || parsed > hi)) ? t('buildings.exterior.range', { min: num(lo), max: num(hi) }) : undefined;
  };
  const hasError = shown.some((key) => errorOf(key) !== undefined);

  const onNumber = (key: NumberKey, text: string) => {
    setTyped((cur) => ({ ...cur, [key]: text }));
    const parsed = parseDecimal(text);
    const [lo, hi] = RANGES[key];
    if (parsed === 'invalid' || (parsed !== null && (parsed < lo || parsed > hi))) return; // shown as an error; the last valid value stays in the draft
    const n = parsed ?? undefined;
    p.onEdit(key === 'floor' ? setFloorAboveGround(value, n) : key === 'wall' ? setWallThickness(value, n) : setPitch(value, n));
  };
  const onType = (type: ExteriorRoofType) => {
    if (type === 'FLAT') setTyped(({ pitch: _p, ...rest }) => rest);
    p.onEdit(setRoofType(value, type));
  };

  const pitchDefault = roofType === 'SHED' ? 12 : 30;
  const hints: Record<NumberKey, { label: string; placeholder: string; hint: string }> = {
    pitch: { label: t('buildings.exterior.pitch'), placeholder: num(pitchDefault), hint: t('buildings.exterior.pitchHint', { value: num(pitchDefault) }) },
    wall: { label: t('buildings.exterior.wall'), placeholder: num(WALL_DEFAULT), hint: t('buildings.exterior.wallHint', { value: num(WALL_DEFAULT) }) },
    floor: { label: t('buildings.exterior.floorAbove'), placeholder: num(0), hint: t('buildings.exterior.floorAboveHint') },
  };
  const field = (key: NumberKey) => (
    <Field
      key={key}
      label={hints[key].label}
      inputMode="decimal"
      autoComplete="off"
      value={textOf(key)}
      placeholder={hints[key].placeholder}
      hint={hints[key].hint}
      {...(errorOf(key) ? { error: errorOf(key)! } : {})}
      onChange={(event) => onNumber(key, event.target.value)}
    />
  );

  const notes = useMemo(() => {
    const seen = new Map<string, number>();
    for (const n of model?.result.notes ?? []) seen.set(n.code, (seen.get(n.code) ?? 0) + 1);
    return ['ID_COLLISION', 'NO_LEVELS', 'LEVEL_UNSUPPORTED', 'BUILDING_HOLE_FILLED', 'LEVEL_APPROXIMATE', 'UNIT_UNPLACED'].filter((c) => seen.has(c));
  }, [model]);
  const refused = model?.roofs.filter((r) => r.fallback).length ?? 0;
  const rooms = model?.result.envelope?.levels.flatMap((l) => l.rooms) ?? [];
  const lowest = rooms.length > 0 ? Math.min(...rooms.map((r) => r.y0)) : 0;
  const highest = rooms.length > 0 && model ? Math.max(...rooms.map((r) => r.top), ...model.roofs.map((r) => r.ridgeY ?? r.eaveY)) : 0;
  const height = model && rooms.length > 0 ? highest - lowest + model.floorAboveGround : null;

  return (
    <section data-testid="building-exterior-card" aria-labelledby="building-exterior-title" className="space-y-4 rounded-xl border border-ink-200 bg-white p-4">
      <div>
        <h2 id="building-exterior-title" className="text-base font-semibold">{t('buildings.exterior.title')}</h2>
        <p className="mt-1 text-sm text-ink-700">{t('buildings.exterior.intro')}</p>
        <p className="mt-1 text-sm text-ink-500">{t('buildings.exterior.approx')}</p>
      </div>

      {p.facadeState === 'loading' && <p role="status" className="text-sm text-ink-500">{t('buildings.exterior.loading')}</p>}
      {p.facadeState === 'error' && (
        <Alert tone="danger">
          {t('buildings.exterior.loadFailed')}
          <Button size="sm" variant="secondary" className="ml-2" onClick={p.onRetry}>{t('buildings.retry')}</Button>
        </Alert>
      )}
      {p.facadeState === 'ready' && !model && <Alert tone="warning">{t('buildings.exterior.empty')}</Alert>}

      <div className="space-y-2">
        <p className="text-sm font-medium text-ink-700">{t('buildings.exterior.roofType')}</p>
        <div role="radiogroup" aria-label={t('buildings.exterior.roofType')} className="flex flex-wrap gap-2">
          {ROOF_TYPES.map((type) => (
            <button key={type} type="button" role="radio" data-testid={`building-roof-${type}`} aria-checked={roofType === type} className={cn(choice, choiceState(roofType === type))} onClick={() => onType(type)}>
              {t(`buildings.exterior.roofTypes.${type}`)}
            </button>
          ))}
        </div>
        {!value?.roof && <p className="text-sm text-ink-500">{t('buildings.exterior.roofDefault')}</p>}
        {refused > 0 && <p data-testid="building-roof-refused" role="status" className="rounded-lg bg-warning-600/10 px-3 py-2 text-sm text-ink-900">{t('buildings.exterior.roofRefused', { count: refused })}</p>}
      </div>

      <div className="grid gap-3 sm:grid-cols-2">{shown.map(field)}</div>
      {height !== null && <p data-testid="building-exterior-height" className="text-sm text-ink-700">{t('buildings.exterior.height', { value: num(height, 1) })}</p>}

      {model && (
        <div data-testid="building-exterior-doors" className="space-y-3">
          <div>
            <h3 className="text-sm font-semibold">{t('buildings.exterior.doorsTitle')}</h3>
            <p className="mt-0.5 text-sm text-ink-700">{t('buildings.exterior.doorsHelp')}</p>
            <p data-testid="building-exterior-doors-count" className="mt-0.5 text-sm text-ink-500">
              {pending === 0 ? t('buildings.exterior.doorsNone') : t('buildings.exterior.doorsCount', { count: pending })}
            </p>
          </div>
          {rows.length > 0 && (
            <div className="space-y-2">
              {bulk ? (
                <div className="space-y-2">
                  <p data-testid="building-exterior-bulk-on" role="status" className="text-sm text-ink-700">{t('buildings.exterior.allBalconyOn')}</p>
                  <Button size="sm" variant="secondary" data-testid="building-exterior-bulk-undo" onClick={() => p.onEdit(setDoorsDefault(value, 'ASK'))}>{t('buildings.exterior.allBalconyUndo')}</Button>
                </div>
              ) : (
                <Button size="sm" variant="secondary" data-testid="building-exterior-bulk" onClick={() => p.onEdit(setDoorsDefault(value, 'BALCONY'))}>{t('buildings.exterior.allBalcony')}</Button>
              )}
            </div>
          )}
          {rows.map((row, i) => {
            const shownAnswer = row.answer ?? (bulk ? 'BALCONY' : null);
            return (
              <div key={row.openingId} data-testid={`building-door-${row.openingId}`} className="space-y-1.5">
                <p id={`building-door-label-${row.openingId}`} className="text-sm text-ink-900">
                  {t('buildings.exterior.doorRow', { n: i + 1, level: levelName(row.levelId), width: metres(row.width) })}
                </p>
                <div role="radiogroup" aria-labelledby={`building-door-label-${row.openingId}`} className="flex flex-wrap gap-2">
                  {DOOR_ANSWERS.map((answer) => (
                    <button key={answer} type="button" role="radio" aria-checked={shownAnswer === answer} className={cn(choice, choiceState(shownAnswer === answer))} onClick={() => p.onEdit(setDoorAnswer(value, row.openingId, answer))}>
                      {t(`buildings.exterior.doorAnswer.${answer}`)}
                    </button>
                  ))}
                </div>
              </div>
            );
          })}
        </div>
      )}

      <div data-testid="building-exterior-entrance" className="space-y-2">
        <h3 className="text-sm font-semibold">{t('buildings.exterior.entranceTitle')}</h3>
        <p className="text-sm text-ink-700">{t('buildings.exterior.entranceHelp')}</p>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" variant={p.marking ? 'primary' : 'secondary'} aria-pressed={p.marking} data-testid="building-exterior-mark" disabled={!model} onClick={() => p.onMarking(!p.marking)}>
            {p.marking ? t('buildings.exterior.entranceMarking') : t('buildings.exterior.entranceMark')}
          </Button>
          <Button size="sm" variant="ghost" data-testid="building-exterior-entrance-clear" disabled={!value?.entrance} onClick={() => { p.onMarking(false); p.onEdit(setEntrance(value, null)); }}>
            {t('buildings.exterior.entranceClear')}
          </Button>
        </div>
        <p data-testid="building-exterior-entrance-state" role="status" className="text-sm text-ink-500">
          {model?.entranceStale ? t('buildings.exterior.entranceStale') : value?.entrance ? t('buildings.exterior.entranceSet') : t('buildings.exterior.entranceNone')}
        </p>
      </div>

      {notes.length > 0 && (
        <ul data-testid="building-exterior-notes" className="list-disc space-y-1 pl-5 text-sm text-ink-700">
          {notes.map((code) => <li key={code}>{t(`buildings.exterior.notes.${code}`)}</li>)}
        </ul>
      )}

      {p.message?.tone === 'danger' && <Alert tone="danger">{p.message.text}</Alert>}
      {p.message?.tone === 'success' && <p data-testid={p.message.testid} role="status" className="text-sm text-emerald-700">{p.message.text}</p>}

      <div className="flex flex-wrap items-center gap-2">
        <Button size="sm" loading={p.busy} disabled={!p.dirty || hasError} data-testid="building-exterior-save" onClick={p.onSave}>{t('buildings.exterior.save')}</Button>
        <Button size="sm" variant="secondary" disabled={!p.dirty || p.busy} onClick={() => { setTyped({}); p.onDiscard(); }}>{t('buildings.exterior.undo')}</Button>
        <Button size="sm" variant="ghost" disabled={!p.hasSaved || p.busy} onClick={() => setConfirmReset(true)}>{t('buildings.exterior.reset')}</Button>
      </div>
      {confirmReset && (
        <Alert tone="warning">
          <p>{t('buildings.exterior.resetConfirm')}</p>
          <div className="mt-2 flex gap-2">
            <Button size="sm" variant="danger" loading={p.busy} onClick={() => { setConfirmReset(false); setTyped({}); p.onReset(); }}>{t('buildings.exterior.resetYes')}</Button>
            <Button size="sm" variant="secondary" onClick={() => setConfirmReset(false)}>{t('common.cancel')}</Button>
          </div>
        </Alert>
      )}
    </section>
  );
}
