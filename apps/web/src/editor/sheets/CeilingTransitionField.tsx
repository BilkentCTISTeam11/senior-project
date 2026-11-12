import { useId, type Dispatch, type SetStateAction } from 'react';
import { useTranslation } from 'react-i18next';
import { fullSplitGeometry } from '@keyif/scene-engine';
import type { CeilingArea, Vec2 } from '@keyif/scene-schema';
import { Alert } from '../../components/ui/Alert';
import { Field } from '../../components/ui/Field';
import {
  allowsFull,
  chamferRunRangeCm,
  defaultRunCm,
  dropMetres,
  dropTransition,
  faceAngleDeg,
  NO_TRANSITION,
  parseTransition,
  runBreaksLimits,
  selectKind,
  TRANSITION_CODE,
  withDropTransition,
  type DropDraftLike,
  type DropMode,
  type TransitionDraft,
  type TransitionKind,
} from './ceilingTransitionDraft';

/**
 * LV-5e-m2: the "Geçiş" control of a dropped ceiling: Dik (vertical riser), Eğimli (a chamfer of a given horizontal
 * width) or Tamamen eğimli (one plane, step line and frame only). `drop` and `frameWidth` are metres; `fullDepth` is
 * the step's distance from the line to its farthest point (metres) when the engine could work it out.
 */
export function CeilingTransitionField({
  mode,
  draft,
  onChange,
  drop,
  frameWidth,
  fullDepth,
  defaultRun,
  hasIssue,
}: {
  mode: DropMode;
  draft: TransitionDraft;
  onChange: (draft: TransitionDraft) => void;
  drop: number | null;
  frameWidth: number | null;
  fullDepth: number | null;
  defaultRun: string;
  /** A CEILING_TRANSITION_INVALID issue (client precheck or server) applies to this ceiling. */
  hasIssue: boolean;
}) {
  const { t } = useTranslation();
  const groupName = useId();
  const runId = useId();
  const errorId = useId();
  const kinds: TransitionKind[] = allowsFull(mode) || draft.kind === 'FULL' ? ['NONE', 'CHAMFER', 'FULL'] : ['NONE', 'CHAMFER'];
  const frame = mode === 'frame' ? (frameWidth ?? undefined) : undefined;
  const parsed = parseTransition(draft);
  const run = parsed && parsed !== 'invalid' && parsed.kind === 'CHAMFER' ? parsed.run : null;
  const range = drop !== null ? chamferRunRangeCm(drop, frame) : null;
  const angle = drop !== null && run !== null ? faceAngleDeg(drop, run) : null;
  const fullAngle =
    drop === null
      ? null
      : mode === 'frame'
        ? frameWidth !== null
          ? faceAngleDeg(drop, frameWidth)
          : null
        : fullDepth !== null
          ? faceAngleDeg(drop, fullDepth)
          : null;

  // A specific cause where it can be told from the numbers, else one generic text per kind.
  let errorKey: string | null = null;
  let errorValues: { min?: number; max?: number } = {};
  if (draft.kind === 'CHAMFER' && parsed === 'invalid') errorKey = 'run';
  else if (hasIssue) {
    if (draft.kind === 'FULL') errorKey = 'full';
    else if (run !== null && frame !== undefined && run >= frame - 1e-9) errorKey = 'frameNarrower';
    else if (run !== null && drop !== null && range && runBreaksLimits(drop, run)) {
      errorKey = 'angleRange';
      errorValues = range;
    } else errorKey = 'chamfer';
  }
  const hint =
    draft.kind === 'CHAMFER'
      ? [range ? t('editor.ceilingTransition.runRange', range) : '', angle !== null ? t('editor.ceilingTransition.angle', { angle }) : '']
          .filter(Boolean)
          .join(' · ')
      : '';

  return (
    <fieldset className="min-w-0 space-y-2" data-testid="ceiling-transition">
      <legend className="text-sm font-medium text-ink-700">{t('editor.ceilingTransition.label')}</legend>
      <div className="flex min-w-0 flex-wrap gap-2">
        {kinds.map((kind) => (
          <label
            key={kind}
            className={`flex min-h-10 cursor-pointer items-center gap-2 rounded-lg border px-3 py-1 text-sm focus-within:outline-2 focus-within:outline-emerald-500 ${draft.kind === kind ? 'border-emerald-500 bg-emerald-500/10' : 'border-ink-200 bg-white'}`}
          >
            <input
              type="radio"
              name={groupName}
              value={kind}
              checked={draft.kind === kind}
              onChange={() => onChange(selectKind(draft, kind, defaultRun))}
            />
            {t(`editor.ceilingTransition.options.${kind}`)}
          </label>
        ))}
      </div>
      {draft.kind === 'CHAMFER' && (
        <Field
          className="min-w-0"
          id={runId}
          label={t('editor.ceilingTransition.run')}
          type="number"
          inputMode="decimal"
          step="1"
          min={range ? String(range.min) : '2'}
          max={range ? String(range.max) : undefined}
          hint={hint || undefined}
          value={draft.runCm}
          data-angle={angle ?? ''}
          aria-invalid={errorKey ? true : undefined}
          aria-describedby={[hint ? `${runId}-hint` : '', errorKey ? errorId : ''].filter(Boolean).join(' ') || undefined}
          // Once the user edits the run, the stored metres are forgotten: only an untouched field sends them back.
          onChange={(e) => onChange({ ...draft, runCm: e.target.value, storedRun: null })}
        />
      )}
      {draft.kind === 'FULL' && drop !== null && fullAngle !== null && (
        <p className="text-sm text-ink-700" data-testid="ceiling-transition-full" data-angle={fullAngle}>
          {t('editor.ceilingTransition.fullLine', { drop: Math.round(drop * 100), angle: fullAngle })}
        </p>
      )}
      {errorKey && (
        <div id={errorId} data-testid="ceiling-transition-error" data-error={errorKey}>
          <Alert tone="danger">{t(`editor.ceilingTransition.errors.${errorKey}`, errorValues)}</Alert>
        </div>
      )}
    </fieldset>
  );
}

/**
 * The control wired to the ceiling drop draft of DimensionsTab: works out the drop, border and FULL depth from the draft,
 * picks the slope issues of the current mode and writes the choice back into the draft.
 */
export function CeilingTransitionSection<D extends DropDraftLike>({
  draft,
  setDraft,
  floorPolygon,
  ceilingHeight,
  baseArea,
  areaIssues,
  frameIssues,
  onEdit,
}: {
  draft: D;
  setDraft: Dispatch<SetStateAction<D | null>>;
  floorPolygon: Vec2[];
  ceilingHeight: number;
  /** The step area parsed WITHOUT its slope (FULL depth comes from its line). */
  baseArea: CeilingArea | null;
  areaIssues: { code: string }[];
  frameIssues: { code: string }[];
  /** Called when the user edits the slope: stale server issues are dropped. */
  onEdit: () => void;
}) {
  const transition = dropTransition(draft) ?? NO_TRANSITION;
  const values = dropMetres(draft);
  const full = draft.mode === 'step' && transition.kind === 'FULL' && baseArea ? fullSplitGeometry(floorPolygon, baseArea, ceilingHeight) : null;
  return (
    <CeilingTransitionField
      mode={draft.mode}
      draft={transition}
      drop={values.drop}
      frameWidth={values.frameWidth}
      fullDepth={full?.ok ? full.dMax : null}
      defaultRun={defaultRunCm(
        values.drop === null ? null : values.drop * 100,
        values.frameWidth === null ? null : values.frameWidth * 100,
      )}
      hasIssue={(draft.mode === 'frame' ? frameIssues : areaIssues).some((i) => i.code === TRANSITION_CODE)}
      onChange={(next) => {
        onEdit();
        setDraft((current) => (current ? withDropTransition(current, next) : current));
      }}
    />
  );
}
