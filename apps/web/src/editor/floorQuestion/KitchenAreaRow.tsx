import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FLOOR_ANSWER_TYPES, FLOORQ_KITCHEN_ZONE_ID, polygonArea, type FloorAnswerType } from '@keyif/scene-engine';
import type { DesignZone, SceneDocument } from '@keyif/scene-schema';
import { cn } from '../../lib/cn';
import { useEditorStore } from '../editor.store';
import { materialByKey } from '../materials';
import { designZonesEditEnabled } from '../designZones/designZonesGate';
import { useDesignZoneEdit } from '../designZones/designZones.store';
import { layerIssueText } from '../designZones/zoneText';
import { answerKitchen, kitchenSameAsSalon, keepKitchen, stepKitchen, useFloorQuestionUi, type KitchenModel, type KitchenWrite } from './floorQuestion';

const CHIP =
  'inline-flex min-h-11 items-center justify-center rounded-full border px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-50';
const LINK = 'inline-flex min-h-11 items-center px-2 text-sm font-semibold underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-50 disabled:no-underline';

type Two = Extract<KitchenModel, { kind: 'two' }>;
type Pressed = FloorAnswerType | 'SAME' | null;

/** The nearest step with a piece from `from` in `dir` (a saturated or refused step is skipped), or null. */
function nextStep(model: Two, dir: 1 | -1): number | null {
  if (model.stepIndex === null) return null;
  for (let i = model.stepIndex + dir; i >= 0 && i < model.steps.length; i += dir) if (model.steps[i]!.piece) return i;
  return null;
}

/**
 * M9-9 9d (spec §3.2–3.4): the kitchen side of an open-plan room, below the salon's chips in the same card (both hosts).
 * - Open until a kitchen answer writes the `floorq-kitchen` zone, or "Salonla aynı" / "Böyle kalsın" (R1); the salon's answer never closes it.
 * - The stepper shows only after the answer, on a zone whose polygon is one of the candidates; a step amends the answer's history entry while
 *   the answer's result line is live, so one "Geri al" reverts the answer and its steps (R4, R5).
 * - A stored zone with zones off is read-only: its answer and "Tek zemin yap" only (R6). A layer BLOCK writes nothing and says why.
 * - While it is on screen the plan outlines the kitchen area (`FloorQuestionPlanOutline`).
 */
export function KitchenAreaRow({ host, model, onOther }: { host: 'sheet' | 'tab'; model: Two; onOther: () => void }) {
  const { t, i18n } = useTranslation();
  const products = useEditorStore((s) => s.products);
  const scene = useEditorStore((s) => s.scene);
  const zones = scene?.designZones;
  const [granted, setGranted] = useState<DesignZone[] | undefined | null>(null);
  const [busy, setBusy] = useState(false);
  // `base`: the answer's own text, kept so an amended step can announce the answer and the new area together.
  const [result, setResult] = useState<{ text: string; base: string; scene: SceneDocument | null } | null>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const focusAfter = useRef<Pressed | 'first' | 'narrow' | 'widen' | null>(null);
  const stepperRef = useRef<HTMLDivElement>(null);
  const wrote = useRef<DesignZone[] | undefined>(undefined);
  const titleId = `floor-question-kitchen-${host}`;

  useEffect(() => useFloorQuestionUi.getState().mountKitchenRow(), []);
  // The result line belongs to this row's last write: the layer changing elsewhere (an undo, the zone editor) takes it away.
  useEffect(() => {
    if (zones !== wrote.current) setResult(null);
  }, [zones]);
  useEffect(() => {
    const target = focusAfter.current;
    if (!target) return;
    focusAfter.current = null;
    if (target === 'narrow' || target === 'widen') {
      // The stepper button just used keeps the focus, unless the step it reached is the last one: then the other one takes it.
      const [own, other] = (['narrow', 'widen'] as const).map((d) => stepperRef.current?.querySelector<HTMLButtonElement>(`[data-testid="floor-kitchen-${d}"]`));
      const first = target === 'narrow' ? own : other;
      const second = target === 'narrow' ? other : own;
      (first && !first.disabled ? first : second)?.focus();
      return;
    }
    const chips = groupRef.current?.querySelectorAll<HTMLButtonElement>('button[data-kitchen-type]');
    const chip = target === 'first' ? chips?.[0] : [...(chips ?? [])].find((c) => c.dataset.kitchenType === target);
    chip?.focus();
  });

  const { state, zone, readOnly } = model;
  const typeName = (type: FloorAnswerType) => t(`editor.floorQuestion.type.${type}`);
  const pressed: Pressed = state.kind === 'answered' ? state.type : state.kind === 'same' ? 'SAME' : null;
  const changing = granted !== null && granted === zones;
  const chipsShown = !readOnly && (state.kind === 'open' || state.kind === 'answered' || state.kind === 'same' || changing);
  const canUndo = !!result?.scene && result.scene === scene;
  const finish = zone?.finish;
  const productName = finish?.productId ? products[finish.productId]?.name : undefined;
  const finishName = finish ? (productName ?? (finish.colorHex ? t('editor.surfaceProducts.freeColor.label', { hex: finish.colorHex }) : t(`editor.materials.${materialByKey(finish.key).nameKey}`))) : '';
  const prev = nextStep(model, -1);
  const next = nextStep(model, 1);
  const stepper = !readOnly && !!zone && model.stepIndex !== null && (state.kind === 'answered' || state.kind === 'own');
  const fmtArea = (piece: Pick<Two['piece'], 'polygon' | 'holes'>) =>
    new Intl.NumberFormat(i18n.language, { minimumFractionDigits: 1, maximumFractionDigits: 1 }).format(polygonArea(piece.polygon) - piece.holes.reduce((sum, h) => sum + polygonArea(h), 0));
  const zoneName = t('editor.floorQuestion.zoneName');

  /** Records a write: the line (with "Geri al" when the scene changed) and the layer it left. */
  const done = (text: string, changed: boolean) => {
    const now = useEditorStore.getState().scene;
    wrote.current = now?.designZones;
    setResult({ text, base: text, scene: changed ? now : null });
  };
  const blockedText = (w: Extract<KitchenWrite, { status: 'blocked' }>) => t('editor.floorQuestion.blocked', { reason: layerIssueText(t, w.code, undefined, w.code) });

  const answer = async (type: FloorAnswerType) => {
    if (type === 'OTHER') {
      onOther();
      return;
    }
    setBusy(true);
    try {
      const r = await answerKitchen(type, model.piece, zoneName);
      if (r.status === 'applied') done(r.product ? t('editor.floorQuestion.kitchenApplied', { product: r.product.name }) : t('editor.floorQuestion.fallback'), true);
      else if (r.status === 'same') done(t('editor.floorQuestion.kitchenSame'), !!zone);
      else if (r.status === 'unchanged') done(t('editor.floorQuestion.unchangedType', { type: typeName(type) }), false);
      else if (r.status === 'blocked') done(blockedText(r), false);
      else setResult(null);
      setGranted(null);
      focusAfter.current = type;
    } finally {
      setBusy(false);
    }
  };
  const same = () => {
    const r = kitchenSameAsSalon();
    if (r.status === 'blocked') done(blockedText(r), false);
    else if (r.status !== 'none') done(t('editor.floorQuestion.kitchenSame'), r.status === 'applied');
    setGranted(null);
    focusAfter.current = 'SAME';
  };
  const single = () => {
    const r = kitchenSameAsSalon();
    if (r.status !== 'none' && r.status !== 'blocked') done(t('editor.floorQuestion.kitchenSingle'), r.status === 'applied');
  };
  const step = (index: number | null) => {
    if (index === null) return;
    const target = model.steps[index]!;
    // One undo for the answer and its steps: while the answer's line is live (checked now, not at render) the step joins its history entry.
    const amend = !!result?.scene && result.scene === useEditorStore.getState().scene;
    const r = stepKitchen(target, amend);
    if (r.status === 'applied') {
      const stepped = t('editor.floorQuestion.kitchenStepped', { area: target.piece ? fmtArea(target.piece) : '' });
      const now = useEditorStore.getState().scene;
      wrote.current = now?.designZones;
      // Every step announces the new area. An amended step keeps the answer's text in front (its undo reverts both); a step of its own stands alone.
      setResult(amend && result ? { text: `${result.base} · ${stepped}`, base: result.base, scene: now } : { text: stepped, base: stepped, scene: now });
      focusAfter.current = index < (model.stepIndex ?? index) ? 'narrow' : 'widen';
    } else if (r.status === 'blocked') done(blockedText(r), false);
  };
  const undo = () => {
    useEditorStore.getState().undo();
    setResult(null);
    focusAfter.current = 'first';
  };
  const draw = () => {
    const ui = useDesignZoneEdit.getState();
    ui.open('FLOOR');
    ui.select(FLOORQ_KITCHEN_ZONE_ID);
  };

  // R6: a read-only zone still shows its answer; the note beside it says why only "Tek zemin yap" is offered.
  let line: string;
  if (state.kind === 'answered') line = productName ? t('editor.floorQuestion.answeredProduct', { type: typeName(state.type), product: productName }) : t('editor.floorQuestion.answered', { type: typeName(state.type) });
  else if (state.kind === 'same') line = t('editor.floorQuestion.answered', { type: t('editor.floorQuestion.sameAsSalon') });
  else if (state.kind === 'own') line = t('editor.floorQuestion.own', { name: finishName });
  else if (state.kind === 'kept') line = t('editor.floorQuestion.kept');
  else line = t('editor.floorQuestion.kitchenHelp');

  return (
    <div data-testid={`floor-question-kitchen-${host}`} data-state={state.kind} data-readonly={readOnly ? 'true' : undefined} className="flex flex-col gap-2 border-t border-ink-200 pt-2">
      <h4 id={titleId} className="text-sm font-semibold text-ink-950">{t('editor.floorQuestion.areaKitchen')}</h4>
      <p className="text-sm text-ink-700" data-testid="floor-question-kitchen-line">{line}</p>
      {readOnly && <p className="text-sm text-ink-700" data-testid="floor-question-kitchen-readonly">{t('editor.floorQuestion.kitchenReadOnly')}</p>}
      {chipsShown && (
        <div ref={groupRef} role="group" aria-labelledby={titleId} className="grid grid-cols-2 gap-2 min-[400px]:flex min-[400px]:flex-wrap">
          {FLOOR_ANSWER_TYPES.map((type) => (
            <button
              key={type}
              type="button"
              data-kitchen-type={type}
              data-testid={`floor-kitchen-${type}`}
              aria-pressed={pressed === type}
              disabled={busy}
              className={cn(CHIP, pressed === type ? 'border-emerald-600 bg-emerald-50 text-ink-950' : 'border-ink-200 bg-white text-ink-950')}
              onClick={() => void answer(type)}
            >
              {typeName(type)}
            </button>
          ))}
          <button
            type="button"
            data-kitchen-type="SAME"
            data-testid="floor-kitchen-same"
            aria-pressed={pressed === 'SAME'}
            disabled={busy}
            className={cn(CHIP, pressed === 'SAME' ? 'border-emerald-600 bg-emerald-50 text-ink-950' : 'border-ink-200 bg-white text-ink-950')}
            onClick={same}
          >
            {t('editor.floorQuestion.sameAsSalon')}
          </button>
        </div>
      )}
      {stepper && (
        <div ref={stepperRef} role="group" aria-label={t('editor.floorQuestion.kitchenArea')} className="flex flex-wrap items-center gap-x-2" data-testid="floor-kitchen-stepper" data-step={model.stepIndex ?? undefined}>
          <span className="text-sm text-ink-700" data-testid="floor-kitchen-area">{t('editor.floorQuestion.kitchenAreaValue', { area: fmtArea(model.piece) })}</span>
          <span aria-hidden="true">·</span>
          <button type="button" className={LINK} data-testid="floor-kitchen-narrow" disabled={prev === null} onClick={() => step(prev)}>{t('editor.floorQuestion.narrow')}</button>
          <span aria-hidden="true">·</span>
          <button type="button" className={LINK} data-testid="floor-kitchen-widen" disabled={next === null} onClick={() => step(next)}>{t('editor.floorQuestion.widen')}</button>
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-2">
        {!readOnly && state.kind === 'open' && <button type="button" className={LINK} data-testid="floor-kitchen-keep" onClick={keepKitchen}>{t('editor.floorQuestion.keep')}</button>}
        {!readOnly && !chipsShown && (
          <button type="button" className={LINK} data-testid="floor-kitchen-change" onClick={() => { setGranted(zones); focusAfter.current = 'first'; }}>
            {t(state.kind === 'own' ? 'editor.floorQuestion.changeAnyway' : 'editor.floorQuestion.change')}
          </button>
        )}
        {zone && <button type="button" className={LINK} data-testid="floor-kitchen-single" onClick={single}>{t('editor.floorQuestion.single')}</button>}
        {zone && !readOnly && designZonesEditEnabled() && <button type="button" className={LINK} data-testid="floor-kitchen-draw" onClick={draw}>{t('editor.floorQuestion.drawArea')}</button>}
      </div>
      <div role="status" data-testid="floor-kitchen-status" className="text-sm text-ink-950">
        {result && (
          <p className="flex flex-wrap items-center gap-x-1 font-semibold">
            <span>{result.text}</span>
            {canUndo && <button type="button" className={LINK} data-testid="floor-kitchen-undo" onClick={undo}>{t('editor.floorQuestion.undo')}</button>}
          </p>
        )}
      </div>
    </div>
  );
}
