import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LIGHT_LINE_EDGES, LIGHT_LINE_LIMITS, type KitchenRunWallRef, type LightLine, type LightLineEdge } from '@keyif/scene-schema';
import { cn } from '../../lib/cn';
import { useEditorStore } from '../editor.store';
import { ChipRadios, PRESS } from '../KitchenControls';
import { KitchenPlanPicker } from '../KitchenPlanPicker';
import { CmStepper } from '../wallTool/CmStepper';
import {
  createWallLine,
  createWasher,
  defaultGapSpan,
  defaultWasherSpan,
  lineCap,
  patchGap,
  patchWasher,
  removeLine,
  setWallLine,
  underFrame,
  type LineNotice,
  type WallLineType,
  type WallSpec,
} from './lightLineActions';
import { addClass, CapHint, cardClass, chipClass, dangerClass, primaryClass, Refusal, secondaryClass } from './lineParts';

const cmOf = (m: number) => Math.round(m * 100);

type WallLine = LightLine & { host: Extract<LightLine['host'], { kind: 'WALL' }> };
const specOf = ({ type, host }: WallLine): WallSpec => ({
  wallId: host.wallId,
  from: host.from,
  to: host.to,
  edge: host.edge,
  ...(type === 'WASHER' ? { offset: host.offset ?? LIGHT_LINE_LIMITS.washerOffset[2] } : {}),
});

/** CV3-11 §9 S5/S6: the shadow gaps or the washers of the walls: pick a wall, then the span and the edge (gap) or the offset (washer). */
export function WallLineCard({ type, all, issueOf }: { type: WallLineType; all: LightLine[]; issueOf: (id: string) => LineNotice | null }) {
  const { t } = useTranslation();
  const room = useEditorStore((s) => s.room);
  const [openId, setOpenId] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [edge, setEdge] = useState<LightLineEdge>('CEILING');
  // A refused spec, adjusted here and then added (a new line) or applied (an edit of the open one).
  const [draft, setDraft] = useState<WallSpec | null>(null);
  const [notice, setNotice] = useState<LineNotice | null>(null);
  // A washer the pick placed away from the default, inside the ceiling frame: said once, until the next action.
  const [moved, setMoved] = useState<{ offset: number; from: number; to: number } | null>(null);
  const gap = type === 'SHADOW_GAP';
  const id = gap ? 'light-lines-gap' : 'light-lines-washer';
  // The gap's span and action test ids have no `-gap` in them.
  const own = gap ? 'light-lines' : id;
  const text = gap ? 'editor.lightLines.gap' : 'editor.lightLines.washer';
  const lines = all.filter((l): l is WallLine => l.type === type && l.host.kind === 'WALL');
  const cap = lineCap(all, type);
  const wallNumber = (wallId: string) => (room?.walls?.findIndex((w) => w.id === wallId) ?? -1) + 1;
  const open = lines.find((l) => l.id === openId);
  // An undo can take the edited line away under its draft.
  const spec = openId && !open ? null : (draft ?? (open ? specOf(open) : null));
  // The washer's ceiling plane has the slot's code: its own wording.
  const worded = (n: LineNotice | null) => (n && !gap && n.code === 'LIGHT_SLOT_CROSSES_PLANE' ? { code: n.code, params: { ...n.params, context: 'washer' } } : n);

  const reset = (next: string | null) => {
    setOpenId(next);
    setPicking(false);
    setDraft(null);
    setNotice(null);
    setMoved(null);
  };
  /** `picked`: a washer from the wall pick may move out to a free offset; "Hat ekle" keeps the offset the user set. */
  const add = (next: WallSpec, picked = false) => {
    const made: ReturnType<typeof createWasher> = picked && !gap ? createWasher(next) : createWallLine(type, next);
    if ('id' in made) {
      reset(made.id);
      return setMoved(made.moved ?? null);
    }
    setPicking(false);
    setOpenId(null);
    setDraft(next);
    setNotice(made.notice);
  };
  const onPick = (ref: KitchenRunWallRef) => {
    const { room: now, scene } = useEditorStore.getState();
    if (!now || !scene || !('wallId' in ref)) return;
    const at: LightLineEdge = gap ? edge : 'CEILING';
    // The same wall (and edge) again opens that line: two on top of each other would only double the price.
    const same = lines.find((l) => l.host.wallId === ref.wallId && l.host.edge === at);
    if (same) return reset(same.id);
    const span = gap ? defaultGapSpan(now, scene, ref.wallId, at) : defaultWasherSpan(now, ref.wallId);
    if (!span) {
      // No ceiling groove under a frame, on any wall: its text points to the cove.
      setNotice({ code: gap && at === 'CEILING' && underFrame(now, scene) ? 'LIGHT_LINE_UNDER_FRAME' : 'wallFull' });
      return;
    }
    add({ wallId: ref.wallId, edge: at, ...span, ...(gap ? {} : { offset: LIGHT_LINE_LIMITS.washerOffset[2] }) }, true);
  };
  const change = (patch: Partial<WallSpec>) => {
    if (!spec) return;
    const next = gap ? patchGap(spec, patch) : patchWasher(spec, patch);
    // A stepper at its limit changes nothing: no empty undo step.
    if (JSON.stringify(next) === JSON.stringify(spec)) return;
    setMoved(null);
    if (draft) {
      setDraft(next);
      setNotice(null);
    } else if (open) {
      // A refused edit stays as a draft: a stored invalid line may need several steps to become valid.
      const refused = setWallLine(type, open.id, next);
      setNotice(refused);
      if (refused) setDraft(next);
    }
  };
  const apply = () => {
    if (!open || !draft) return;
    const refused = setWallLine(type, open.id, draft);
    setNotice(refused);
    if (!refused) setDraft(null);
  };
  const edgeChips = (value: LightLineEdge, onChange: (edge: LightLineEdge) => void) => (
    <ChipRadios<LightLineEdge>
      labelledBy="light-lines-edge"
      value={value}
      options={LIGHT_LINE_EDGES.map((e) => ({ value: e, label: t(`editor.lightLines.edge.${e}`) }))}
      onChange={onChange}
    />
  );
  const shown = worded(notice ?? (open && !draft ? issueOf(open.id) : null));

  return (
    <div className={cardClass} data-testid={id}>
      <p className="text-sm font-medium">{t(`editor.lightLines.type.${type}`)}</p>
      {gap && (
        <span id="light-lines-edge" className="sr-only">
          {t('editor.lightLines.edge.title')}
        </span>
      )}
      {lines.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {lines.map((line, i) => (
            <button key={line.id} type="button" aria-pressed={line.id === open?.id} data-testid={`${id}-${i + 1}`} onClick={() => reset(line.id === open?.id ? null : line.id)} className={chipClass(line.id === open?.id)}>
              {t(`${text}.chip`, { n: i + 1, wall: wallNumber(line.host.wallId) || t('editor.lightLines.gap.wallGone'), edge: t(`editor.lightLines.edge.${line.host.edge}`) })}
            </button>
          ))}
        </div>
      )}
      {picking ? (
        <div className="mt-2" data-testid={`${own}-pick`}>
          {gap &&
            edgeChips(edge, (e) => {
              setEdge(e);
              setNotice(null);
            })}
          <p className="my-2 text-xs text-ink-700">{t('editor.lightLines.gap.pick')}</p>
          <KitchenPlanPicker picks={[]} onToggle={onPick} compact roomWallsOnly />
          <button type="button" onClick={() => reset(null)} className={cn('mt-2', secondaryClass, PRESS)}>
            {t('editor.lightLines.gap.cancel')}
          </button>
        </div>
      ) : (
        <>
          <button
            type="button"
            data-testid={`${id}-new`}
            disabled={cap !== null}
            onClick={() => {
              reset(null);
              setPicking(true);
            }}
            className={cn(addClass, PRESS)}
          >
            + {t(`${text}.new`)}
          </button>
          <CapHint cap={cap} />
        </>
      )}
      <Refusal notice={shown} />
      {moved && open && (
        <p role="status" data-testid={`${id}-moved`} className="mt-2 text-xs text-ink-700">
          {t('editor.lightLines.washer.moved', { offset: cmOf(moved.offset), from: cmOf(moved.from), to: cmOf(moved.to) })}
        </p>
      )}
      {spec && (
        <div className="mt-2 space-y-1.5 rounded-xl bg-ink-50 p-2" data-testid={`${id}-open`}>
          <p className="text-[13px] text-ink-950">{wallNumber(spec.wallId) ? t('editor.kitchen.pick.wall', { n: wallNumber(spec.wallId) }) : t('editor.lightLines.gap.wallGone')}</p>
          {gap && edgeChips(spec.edge, (e) => change({ edge: e }))}
          <CmStepper label={t('editor.lightLines.gap.from')} value={cmOf(spec.from)} testId={`${own}-from`} onStep={(d) => change({ from: spec.from + d / 100 })} />
          <CmStepper label={t('editor.lightLines.gap.to')} value={cmOf(spec.to)} testId={`${own}-to`} onStep={(d) => change({ to: spec.to + d / 100 })} />
          {!gap && <CmStepper label={t('editor.lightLines.offset')} value={cmOf(spec.offset ?? LIGHT_LINE_LIMITS.washerOffset[2])} testId={`${own}-offset`} onStep={(d) => change({ offset: (spec.offset ?? LIGHT_LINE_LIMITS.washerOffset[2]) + d / 100 })} />}
          {draft && (
            <button type="button" data-testid={open ? `${own}-apply` : `${own}-add`} disabled={!open && cap !== null} onClick={() => (open ? apply() : add(draft))} className={cn(primaryClass, PRESS)}>
              {t(`editor.lightLines.${open ? 'apply' : 'add'}`)}
            </button>
          )}
          {open && (
            <button
              type="button"
              data-testid={`${own}-remove`}
              onClick={() => {
                removeLine(open.id);
                reset(null);
              }}
              className={cn(dangerClass, PRESS)}
            >
              {t('editor.lightLines.remove')}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
