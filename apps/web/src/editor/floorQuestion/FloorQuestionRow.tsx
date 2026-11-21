import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { FLOOR_ANSWER_TYPES, type FloorAnswerType } from '@keyif/scene-engine';
import { type MaterialRef, type SceneDocument } from '@keyif/scene-schema';
import { cn } from '../../lib/cn';
import { useEditorStore } from '../editor.store';
import { materialByKey } from '../materials';
import { answerFloor, keepFloor, useFloorQuestion, useFloorQuestionUi } from './floorQuestion';
import { KitchenAreaRow } from './KitchenAreaRow';

const CHIP =
  'inline-flex min-h-11 items-center justify-center rounded-full border px-4 text-sm font-semibold focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500 disabled:opacity-50';
const LINK = 'inline-flex min-h-11 items-center px-2 text-sm font-semibold underline focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500';

/**
 * M9-9 9c (spec §2, §7): "Zemin ne?" for the whole floor, the same component in the review sheet ("Taranan eşyalar") and the floor tab.
 * Four chips in a `role="group"`; each a `<button aria-pressed>` (arrow keys never answer). An answer is ONE commit with its own
 * "Geri al" while the scene is still the answered one. "Diğer" is the host's (the sheet opens the floor tab, the tab focuses its picker).
 */
export function FloorQuestionRow({ host, onOther }: { host: 'sheet' | 'tab'; onOther: () => void }) {
  const { t } = useTranslation();
  const { shown, state, kitchen } = useFloorQuestion();
  const products = useEditorStore((s) => s.products);
  const floor = useEditorStore((s) => s.scene?.floor);
  const scene = useEditorStore((s) => s.scene);
  // "Yine de değiştir" / "Yanıtı değiştir" is granted for ONE floor ref: any other change of the floor (the user's own pick, an undo, a redo)
  // takes it back, so a floor the user chose is never replaced without a fresh tap (code review H2).
  const [grantedFor, setGrantedFor] = useState<MaterialRef | null>(null);
  const [busy, setBusy] = useState(false);
  const [result, setResult] = useState<{ text: string; scene: SceneDocument | null } | null>(null);
  const groupRef = useRef<HTMLDivElement>(null);
  const focusAfter = useRef<FloorAnswerType | 'first' | null>(null);
  /** The floor ref the row's own last answer left; a different one means the floor changed elsewhere and the result line goes. */
  const wrote = useRef<MaterialRef | undefined>(undefined);

  useEffect(() => {
    if (floor !== wrote.current) setResult(null);
  }, [floor]);

  useEffect(() => {
    const target = focusAfter.current;
    if (!target) return;
    focusAfter.current = null;
    const chips = groupRef.current?.querySelectorAll<HTMLButtonElement>('button[data-floor-type]');
    const chip = target === 'first' ? chips?.[0] : [...(chips ?? [])].find((c) => c.dataset.floorType === target);
    chip?.focus();
  });

  if (!shown || !floor) return null;
  const titleId = `floor-question-${host}`;
  // 9d: an open-plan kitchen is asked on its own row; the salon's chips are then labelled by their own area title.
  const two = kitchen.kind === 'two';
  const groupLabel = two ? `${titleId}-salon` : titleId;
  // A kitchen room (the kitchen would be ≥ 70 % of the floor): Seramik comes first (§3.1).
  const types: readonly FloorAnswerType[] = kitchen.kind === 'none' && kitchen.kitchenRoom ? ['CERAMIC', 'PARQUET', 'CARPET', 'OTHER'] : FLOOR_ANSWER_TYPES;
  const typeName = (type: FloorAnswerType) => t(`editor.floorQuestion.type.${type}`);
  const pressed = state.kind === 'answered' ? state.type : null;
  // The chips stay while the question is open or answered (the pressed chip shows the answer); a floor of the user's own or "Böyle kalsın" needs a tap first.
  const changing = grantedFor !== null && grantedFor === floor;
  const chipsShown = state.kind === 'open' || state.kind === 'answered' || changing;
  const canUndo = !!result?.scene && result.scene === scene;
  const productName = floor.productId ? products[floor.productId]?.name : undefined;
  const floorName = floor.colorHex
    ? t('editor.surfaceProducts.freeColor.label', { hex: floor.colorHex })
    : (productName ?? t(`editor.materials.${materialByKey(floor.key).nameKey}`));

  const answer = async (type: FloorAnswerType) => {
    if (type === 'OTHER') {
      useFloorQuestionUi.getState().setPickArea('floor');
      onOther();
      return;
    }
    setBusy(true);
    try {
      // An answered floor may hold a member's built-in key alone (a fallback write or a refused-save repair), which is not writable by the
      // slot rule: the answer that explains it grants the overwrite, as "Yine de değiştir" does for the user's own floor (code review H1).
      const outcome = await answerFloor(type, state.kind === 'answered' || (state.kind === 'own' && changing));
      const now = useEditorStore.getState().scene;
      wrote.current = now?.floor;
      if (outcome.status === 'applied') {
        const name = outcome.product?.name;
        setResult({ text: name ? t('editor.floorQuestion.applied', { product: name }) : t('editor.floorQuestion.fallback'), scene: now });
      } else if (outcome.status === 'unchanged') {
        setResult({ text: type === 'PARQUET' ? t('editor.floorQuestion.unchanged') : t('editor.floorQuestion.unchangedType', { type: typeName(type) }), scene: null });
      } else setResult(null);
      // 'own' (the floor changed under the tap) or 'none' (read-only): nothing was written; the own line and "Yine de değiştir" show again.
      setGrantedFor(null);
      // The answered chip keeps the focus when it is still on screen, else the group's first chip comes back with "Yanıtı değiştir".
      focusAfter.current = type;
    } finally {
      setBusy(false);
    }
  };
  const undo = () => {
    useEditorStore.getState().undo();
    setResult(null);
    focusAfter.current = 'first';
  };

  let line: string;
  if (state.kind === 'answered') line = productName ? t('editor.floorQuestion.answeredProduct', { type: typeName(state.type), product: productName }) : t('editor.floorQuestion.answered', { type: typeName(state.type) });
  else if (state.kind === 'own') line = t('editor.floorQuestion.own', { name: floorName });
  else if (state.kind === 'kept') line = t('editor.floorQuestion.kept');
  else line = t('editor.floorQuestion.help');

  return (
    <section aria-labelledby={titleId} data-testid={`floor-question-${host}`} data-state={state.kind} className="flex flex-col gap-2 rounded-xl border border-ink-200 p-3">
      <h3 id={titleId} className="text-sm font-semibold text-ink-950">{t('editor.floorQuestion.title')}</h3>
      {two && <h4 id={groupLabel} className="text-sm font-semibold text-ink-950">{t('editor.floorQuestion.areaSalon')}</h4>}
      <p className="text-sm text-ink-700" data-testid="floor-question-line">{line}</p>
      {chipsShown && (
        <div ref={groupRef} role="group" aria-labelledby={groupLabel} className="grid grid-cols-2 gap-2 min-[400px]:flex min-[400px]:flex-wrap">
          {types.map((type) => (
            <button
              key={type}
              type="button"
              data-floor-type={type}
              data-testid={`floor-answer-${type}`}
              aria-pressed={pressed === type}
              disabled={busy}
              className={cn(CHIP, pressed === type ? 'border-emerald-600 bg-emerald-50 text-ink-950' : 'border-ink-200 bg-white text-ink-950')}
              onClick={() => void answer(type)}
            >
              {typeName(type)}
            </button>
          ))}
        </div>
      )}
      <div className="flex flex-wrap items-center gap-x-2">
        {state.kind === 'open' && <button type="button" className={LINK} data-testid="floor-keep" onClick={keepFloor}>{t('editor.floorQuestion.keep')}</button>}
        {!chipsShown && (
          <button type="button" className={LINK} data-testid="floor-change" onClick={() => { setGrantedFor(floor); focusAfter.current = 'first'; }}>
            {t(state.kind === 'own' ? 'editor.floorQuestion.changeAnyway' : 'editor.floorQuestion.change')}
          </button>
        )}
      </div>
      <div role="status" data-testid="floor-question-status" className="text-sm text-ink-950">
        {result && (
          <p className="flex flex-wrap items-center gap-x-1 font-semibold">
            <span>{result.text}</span>
            {canUndo && <button type="button" className={LINK} data-testid="floor-question-undo" onClick={undo}>{t('editor.floorQuestion.undo')}</button>}
          </p>
        )}
      </div>
      {kitchen.kind === 'hint' && <p className="text-sm text-ink-700" data-testid="floor-question-nozones">{t('editor.floorQuestion.noZones')}</p>}
      {kitchen.kind === 'two' && (
        <KitchenAreaRow
          host={host}
          model={kitchen}
          onOther={() => {
            useFloorQuestionUi.getState().setPickArea('kitchen');
            onOther();
          }}
        />
      )}
    </section>
  );
}
