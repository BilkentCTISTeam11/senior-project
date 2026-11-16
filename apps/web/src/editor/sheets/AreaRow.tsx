import { memo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { fullSplitGeometry } from '@keyif/scene-engine';
import type { CeilingArea, Vec2 } from '@keyif/scene-schema';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Field } from '../../components/ui/Field';
import { CeilingStepPicker, StepGoneAlert } from './CeilingStepPicker';
import { CeilingTransitionField } from './CeilingTransitionField';
import {
  allowsFull,
  defaultRunCm,
  NO_TRANSITION,
  TRANSITION_CODE,
} from './ceilingTransitionDraft';
import { convertOps, type ConvertOp } from '../areaEdit/areaEditDraft';
import { areaIssueKey, scanNote, uid, type AreaKind, type AreaRow as Row, type GroupItem, type RowError } from './areaListDraft';

const P = 'editor.areaList';
const RECT_KEYS = ['x', 'z', 'width', 'depth'] as const;

export interface RowIssue {
  code: string;
  message?: string;
  /** LV-8d: the rule behind a `CEILING_FRAME_PROFILE_INVALID`, or a profile's `CEILING_FRAME_TOO_WIDE` (ring failure). */
  reason?: string;
}

/** What a row shows (primitives only, so a memoised row re-renders only when its own data changed). */
export interface CommonData {
  kind: AreaKind;
  /** 1-based position in the list (the number in the name). */
  n: number;
  /** Absolute level text for the name: `{cm}` of the floor (raised) or of the ceiling underside. */
  levelCm: number;
  highlighted: boolean;
}
interface Common extends CommonData {
  onHighlight: () => void;
  onDelete: () => void;
}

const stepperButton = 'inline-flex size-11 shrink-0 items-center justify-center rounded-lg border border-ink-200 bg-white text-lg font-semibold text-ink-800 active:bg-ink-100';

/** The height stepper (1 cm per press) with the typed value between its buttons; rows are at least 44 pt tall. */
function HeightStepper({ value, onChange, label, rowName }: { value: string; onChange: (text: string) => void; label: string; rowName: string }) {
  const { t } = useTranslation();
  const step = (delta: number) => {
    const n = Number(value);
    // 12.5 + 1 is 13.5 (never rounded up first); the floor of a height is 1 cm.
    onChange(String(Math.max(1, Math.round(((Number.isFinite(n) ? n : 0) + delta) * 100) / 100)));
  };
  return (
    <div className="flex shrink-0 items-end gap-1" role="group" aria-label={label}>
      <button type="button" className={stepperButton} aria-label={`${t(`${P}.stepDown`)} · ${rowName}`} data-testid="area-row-down" onClick={() => step(-1)}>
        −
      </button>
      <Field
        className="w-20 min-w-0"
        label={label}
        type="number"
        inputMode="decimal"
        step="1"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        data-testid="area-row-height"
      />
      <button type="button" className={stepperButton} aria-label={`${t(`${P}.stepUp`)} · ${rowName}`} data-testid="area-row-up" onClick={() => step(1)}>
        +
      </button>
    </div>
  );
}

function RowShell({
  common,
  name,
  note,
  testId,
  dataKey,
  stepper,
  actions,
  children,
  issues,
}: {
  common: Common;
  name: string;
  note?: string;
  testId: string;
  dataKey: string;
  stepper: React.ReactNode;
  actions?: React.ReactNode;
  children?: React.ReactNode;
  issues: RowIssue[];
}) {
  const { t } = useTranslation();
  const prefix = common.kind === 'raised' ? 'editor.raisedArea' : 'editor.ceilingArea';
  return (
    <li
      data-testid={testId}
      data-key={dataKey}
      data-highlighted={common.highlighted ? 'true' : undefined}
      className={`min-w-0 space-y-2 rounded-xl border px-3 py-2 ${common.highlighted ? 'border-emerald-500 bg-emerald-500/10' : 'border-ink-200 bg-white'}`}
    >
      <div className="flex min-h-11 min-w-0 flex-wrap items-end justify-between gap-2">
        <button
          type="button"
          className="min-h-11 min-w-0 flex-1 text-left text-sm font-medium text-ink-900"
          aria-pressed={common.highlighted}
          onClick={common.onHighlight}
          data-testid="area-row-name"
        >
          <span className="block truncate">{name}</span>
          {note && <span className="block text-xs font-normal text-ink-500">{note}</span>}
        </button>
        {stepper}
      </div>
      {children}
      {issues.map((issue, i) => (
        <p key={`${issue.code}-${i}`} role="alert" className="text-xs text-danger-600" data-testid="area-row-issue" data-code={issue.code}>
          {t(areaIssueKey(prefix, issue), { defaultValue: issue.message ?? t('common.error') })}
        </p>
      ))}
      <div className="flex flex-wrap gap-2">
        {actions}
        <Button type="button" size="sm" variant="secondary" className="min-h-11" data-testid="area-row-delete" onClick={common.onDelete}>
          {t(`${P}.remove`)}
        </Button>
      </div>
    </li>
  );
}

/** One area of the raised-floor or ceiling list. Memoised: every prop is a primitive or stable between edits of other rows. */
export const AreaRowView = memo(function AreaRowView({
  row,
  common: data,
  floorPolygon,
  ceilingHeight,
  parsedArea,
  error,
  issues,
  rise,
  hiddenUnder,
  slabs = false,
  doorsBelow,
  liftDoors,
  onLiftDoors,
  onToggleLift,
  onConvert,
  wallLabels,
  onChange,
  onHighlight,
  onDelete,
}: {
  row: Row;
  common: CommonData;
  floorPolygon: Vec2[];
  ceilingHeight: number;
  parsedArea: CeilingArea | null;
  error?: RowError;
  issues: RowIssue[];
  /** A step's rise relative to the level it starts from (cm), when it has one. */
  rise: number | null;
  hiddenUnder: boolean;
  /** LV-8d-3 (flag `VITE_AREA_SLABS`): the "Kalınlık" field of a ceiling area (a thin slab instead of a solid drop). */
  slabs?: boolean;
  doorsBelow: number;
  liftDoors: boolean;
  onLiftDoors: (lift: boolean) => void;
  /** LV-8b (flag on): per-area lift (the row toggles its OWN id), row conversions and named wall labels in the step picker. */
  onToggleLift?: (key: string) => void;
  onConvert?: (key: string, op: ConvertOp) => void;
  wallLabels?: (p: Vec2) => string;
  onChange: (key: string, patch: Partial<Row>, coalesce: string) => void;
  onHighlight: (key: string) => void;
  onDelete: (key: string) => void;
}) {
  const { t } = useTranslation();
  const common: Common = { ...data, onHighlight: () => onHighlight(row.key), onDelete: () => onDelete(row.key) };
  const [open, setOpen] = useState(row.shape === 'split' && !row.step?.a);
  const raised = row.kind === 'raised';
  const heightLabel = t(raised ? 'editor.raisedArea.elevation' : 'editor.ceilingArea.elevation');
  const cmText = row.elevation;
  const name =
    row.shape === 'stored'
      ? t(`${P}.rowScanned`, { n: common.n, cm: cmText })
      : (row.shape === 'split' || row.shape === 'band') && rise !== null
        ? t(`${P}.rowStep`, { n: common.n, rise: `${rise > 0 ? '+' : ''}${rise}`, level: common.levelCm })
        : t(`${P}.rowArea`, { n: common.n, cm: cmText });
  const note = [
    raised ? t(`${P}.level`, { cm: common.levelCm }) : t(`${P}.levelCeiling`, { cm: common.levelCm }),
    hiddenUnder ? t(`${P}.hiddenUnder`) : '',
  ]
    .filter(Boolean)
    .join(' · ');
  const provenance = scanNote(row.base);
  const setElevation = (text: string) => onChange(row.key, { elevation: text, ...(row.step ? { step: { ...row.step, elevation: text } } : {}) }, `${row.key}:elevation`);
  const mode = row.shape === 'split' ? 'step' : 'area';
  const drop = Number(row.elevation) > 0 ? Number(row.elevation) / 100 : null;
  const full = row.shape === 'split' && row.transition?.kind === 'FULL' && parsedArea ? fullSplitGeometry(floorPolygon, parsedArea, ceilingHeight) : null;
  const gone = error === 'split';
  const transitionIssue = issues.some((i) => i.code === TRANSITION_CODE);
  const plainIssues = issues.filter((i) => i.code !== TRANSITION_CODE && !(gone && (i.code === 'RAISED_SPLIT_INVALID' || i.code === 'CEILING_SPLIT_INVALID')));
  const showTransition = !raised && row.transition !== undefined && !gone;
  // A slab cannot have a slope, holes or a step line (the engine refuses them); free polygons and rectangles may.
  const slabHeld = slabs && !raised && (row.thickness ?? '').trim() !== ''; // a thickness that cannot stay can always be emptied
  const slabAllowed = slabHeld || slabs && !raised && (row.shape === 'rect' || (row.shape === 'stored' && (row.base.holes?.length ?? 0) === 0)) && (row.transition === undefined || row.transition.kind === 'NONE');

  return (
    <RowShell
      common={common}
      name={name}
      note={note}
      testId="area-row"
      dataKey={row.key}
      stepper={<HeightStepper value={row.elevation} label={heightLabel} onChange={setElevation} rowName={name} />}
      issues={plainIssues}
      actions={
        <>
          {(row.shape === 'rect' || row.shape === 'split') && (
            <Button type="button" size="sm" variant="secondary" className="min-h-11" aria-expanded={open} data-testid="area-row-edit" onClick={() => setOpen((o) => !o)}>
              {t(`${P}.edit`)}
            </Button>
          )}
          {onConvert && !(row.shape === 'split' && !row.step?.a) &&
            convertOps(row.base).map((op) => (
              <Button key={op} type="button" size="sm" variant="secondary" className="min-h-11" data-testid={`area-row-convert-${op}`} onClick={() => onConvert(row.key, op)}>
                {t(`editor.areaEdit.convert.${op === 'toRect' ? (row.base.polygon && !row.base.split && !row.base.bandSplit ? 'freeToRect' : 'splitToRect') : op}`)}
              </Button>
            ))}
        </>
      }
    >
      {row.shape === 'stored' && (row.base.holes?.length ?? 0) > 0 && !raised ? (
        <p className="text-xs text-ink-500" data-testid="area-row-ring">{t(`${P}.ringHint`, { count: row.base.holes!.length })}</p>
      ) : (
        row.shape === 'stored' && <p className="text-xs text-ink-500" data-testid="area-row-scanned">{t(`${P}.scannedHint`)}</p>
      )}
      {provenance && (
        <p className="text-xs text-ink-500" data-testid="area-row-origin">
          {t(provenance.edited ? `${P}.originEdited` : `${P}.originScanned`, { cm: provenance.cm })}
        </p>
      )}
      {error === 'numbers' && <p role="alert" className="text-xs text-danger-600">{t(`${raised ? 'editor.raisedArea' : 'editor.ceilingArea'}.invalidNumbers`)}</p>}
      {doorsBelow > 0 && (
        <div className="space-y-2" data-testid="raised-doors-note">
          <Alert tone="info">{t(liftDoors ? 'editor.raisedSide.doorsPending' : 'editor.raisedSide.doorsNote', { count: doorsBelow })}</Alert>
          <Button type="button" size="sm" variant="secondary" className={onToggleLift ? 'min-h-11' : undefined} data-testid={onToggleLift ? 'raised-doors-toggle' : undefined} onClick={() => (onToggleLift ? onToggleLift(row.key) : onLiftDoors(!liftDoors))}>
            {t(liftDoors ? 'editor.raisedSide.doorsCancel' : 'editor.raisedSide.doorsAction')}
          </Button>
        </div>
      )}
      {open && row.shape === 'rect' && row.rect && (
        <div className="grid min-w-0 grid-cols-2 gap-3" data-testid="area-row-rect">
          {RECT_KEYS.map((key) => (
            <Field
              key={key}
              className="min-w-0"
              label={t(`${raised ? 'editor.raisedArea' : 'editor.ceilingArea'}.${key}`)}
              type="number"
              inputMode="decimal"
              step="1"
              min={key === 'width' || key === 'depth' ? '1' : '0'}
              value={row.rect![key]}
              onChange={(e) => onChange(row.key, { rect: { ...row.rect!, [key]: e.target.value } }, `${row.key}:${key}`)}
            />
          ))}
        </div>
      )}
      {open && row.shape === 'split' && row.step && !gone && (
        <CeilingStepPicker
          floorPolygon={floorPolygon}
          draft={{ ...row.step, transition: row.transition }}
          autoFocus={false}
          showFitError={Boolean(row.step.a && row.step.b)}
          i18nPrefix={raised ? 'editor.raisedSide' : 'editor.ceilingStep'}
          showSlopeHint={!raised}
          {...(wallLabels ? { wallLabels } : {})}
          onChange={({ transition: _t, ...step }) => onChange(row.key, { step, elevation: step.elevation }, `${row.key}:step`)}
        />
      )}
      {row.shape === 'split' && row.step && gone && row.step.a && row.step.b && (
        <StepGoneAlert
          i18nPrefix={raised ? 'editor.raisedSide' : 'editor.ceilingStep'}
          goneKey={raised ? 'gone' : 'errors.CEILING_SPLIT_INVALID'}
          onMove={() => {
            setOpen(true);
            onChange(row.key, { step: { ...row.step!, id: uid(), a: null, b: null } }, `${row.key}:move`);
          }}
          onRemove={common.onDelete}
        />
      )}
      {!raised && row.slabCleared && (
        <p className="text-xs text-ink-500" data-testid="area-row-slab-cleared">{t(`${P}.slabCleared`)}</p>
      )}
      {slabAllowed && (
        <Field
          className="w-40 min-w-0"
          label={t('editor.ceilingArea.thickness')}
          type="number"
          inputMode="decimal"
          step="1"
          min="1"
          max="30"
          placeholder={t('editor.ceilingArea.thicknessNone')}
          value={row.thickness ?? ''}
          onChange={(e) => onChange(row.key, { thickness: e.target.value }, `${row.key}:thickness`)}
          data-testid="area-row-thickness"
        />
      )}
      {showTransition && (
        <CeilingTransitionField
          mode={allowsFull(mode) && row.shape === 'split' ? 'step' : 'area'}
          draft={row.transition ?? NO_TRANSITION}
          drop={drop}
          frameWidth={null}
          fullDepth={full?.ok ? full.dMax : null}
          defaultRun={defaultRunCm(drop === null ? null : drop * 100, null)}
          hasIssue={transitionIssue}
          onChange={(transition) => onChange(row.key, { transition }, `${row.key}:transition`)}
        />
      )}
    </RowShell>
  );
});

/** One row for a whole group (a generated set of areas): height and delete, and "Ayır" to split it into ordinary rows. */
export function GroupRowView({
  group,
  common,
  label,
  onDetach,
  onElevation,
  issues,
  heightText,
  mixed,
  extra,
}: {
  group: GroupItem;
  common: Common;
  label: string;
  onDetach: () => void;
  onElevation: (text: string) => void;
  issues: RowIssue[];
  heightText: string;
  /** The members stand at different heights: no stepper (it would flatten them), read-only text instead. */
  mixed: boolean;
  /** LV-8d (8d-2): the preset's own fields, under the row's name (flag `VITE_AREA_PRESETS`). */
  extra?: React.ReactNode;
}) {
  const { t } = useTranslation();
  const [confirm, setConfirm] = useState(false);
  const raised = group.rows[0]?.kind === 'raised';
  return (
    <RowShell
      common={common}
      name={label}
      note={raised ? t(`${P}.level`, { cm: common.levelCm }) : t(`${P}.levelCeiling`, { cm: common.levelCm })}
      testId="area-group-row"
      dataKey={group.groupId}
      stepper={
        mixed ? (
          <p className="text-xs text-ink-500" data-testid="area-group-mixed">{t(`${P}.groupMixed`)}</p>
        ) : (
          <HeightStepper value={heightText} label={t(raised ? 'editor.raisedArea.elevation' : 'editor.ceilingArea.elevation')} onChange={onElevation} rowName={label} />
        )
      }
      issues={issues}
      actions={
        <Button type="button" size="sm" variant="secondary" className="min-h-11" data-testid="area-group-detach" onClick={() => setConfirm(true)}>
          {t(`${P}.groupDetach`)}
        </Button>
      }
    >
      {extra}
      {confirm && (
        <div className="space-y-2" data-testid="area-group-confirm">
          <Alert tone="info">{t(`${P}.groupDetachConfirm`, { count: group.rows.length })}</Alert>
          <div className="flex gap-2">
            <Button
              type="button"
              size="sm"
              data-testid="area-group-detach-confirm"
              onClick={() => {
                setConfirm(false);
                onDetach();
              }}
            >
              {t(`${P}.groupDetach`)}
            </Button>
            <Button type="button" size="sm" variant="secondary" onClick={() => setConfirm(false)}>
              {t(`${P}.cancel`)}
            </Button>
          </div>
        </div>
      )}
    </RowShell>
  );
}
