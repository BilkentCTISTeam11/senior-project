import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { LIGHT_LINE_EDGES, type KitchenRunWallRef, type LightLine, type LightLineEdge } from '@keyif/scene-schema';
import { cn } from '../../lib/cn';
import { useEditorStore } from '../editor.store';
import { layerIssueText } from '../designZones/zoneText';
import { ChipRadios, PRESS } from '../KitchenControls';
import { KitchenPlanPicker } from '../KitchenPlanPicker';
import { CmStepper } from '../wallTool/CmStepper';
import { appliedFrame, createGap, defaultGapSpan, lightLinesOf, lineIssues, patchGap, removeLine, setCove, setGap, underFrame, type GapSpec, type LineNotice } from './lightLineActions';

const cardClass = 'rounded-xl border border-ink-200 bg-white p-3';
const dangerClass = 'h-11 w-full rounded-full border border-ink-200 text-[13px] font-medium text-danger-600';
const cmOf = (m: number) => Math.round(m * 100);

type GapLine = LightLine & { host: Extract<LightLine['host'], { kind: 'WALL' }> };
const isGap = (line: LightLine): line is GapLine => line.type === 'SHADOW_GAP' && line.host.kind === 'WALL';
const specOf = ({ host }: GapLine): GapSpec => ({ wallId: host.wallId, from: host.from, to: host.to, edge: host.edge });

function Refusal({ notice }: { notice: LineNotice | null }) {
  const { t } = useTranslation();
  if (!notice) return null;
  return (
    <p role="alert" data-testid="light-lines-notice" data-code={notice.code} className="mt-2 rounded-xl bg-danger-50 px-3 py-2 text-xs text-danger-600">
      {layerIssueText(t, notice.code, notice.params, notice.code)}
    </p>
  );
}

/**
 * CV3-11 §9 S5: "Gizli aydınlatma hatları" of the lights sheet: the cove of the ceiling frame and the shadow gaps of the walls.
 * §10: the cove needs `features.lightLines` and design zones; the shadow gap also wall treatments and design walls.
 */
export function LightLinesSection({ className }: { className?: string }) {
  const { t } = useTranslation();
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  const baseline = useEditorStore((s) => s.designZonesBaseline);
  const cove = useEditorStore((s) => s.lightLinesEnabled && s.designZonesEnabled);
  const gaps = useEditorStore((s) => s.lightLinesEnabled && s.designZonesEnabled && s.wallTreatmentsEnabled && s.designWallsEnabled);
  const issues = useMemo(() => (room && scene ? lineIssues(room, scene, baseline) : []), [room, scene, baseline]);
  const frame = useMemo(() => (room && scene ? appliedFrame(room, scene) : null), [room, scene]);
  if (!room || !scene || (!cove && !gaps)) return null;
  const lines = lightLinesOf(scene.designZones ?? []);
  const issueOf = (id: string): LineNotice | null => {
    const issue = issues.find((i) => i.zoneIds[0] === id);
    return issue ? { code: issue.code, params: issue.details } : null;
  };
  return (
    <section className={cn('space-y-2', className)} data-testid="light-lines">
      <p className="text-sm font-semibold">{t('editor.lightLines.title')}</p>
      {cove && <CoveCard frame={frame} lines={lines.filter((l) => l.type === 'COVE')} issueOf={issueOf} />}
      {gaps && <GapCard lines={lines.filter(isGap)} issueOf={issueOf} />}
    </section>
  );
}

function CoveCard({ frame, lines, issueOf }: { frame: { zoneId?: string; hasLip: boolean } | null; lines: LightLine[]; issueOf: (id: string) => LineNotice | null }) {
  const { t } = useTranslation();
  const [notice, setNotice] = useState<LineNotice | null>(null);
  const hostOf = (line: LightLine) => (line.host.kind === 'FRAME' ? line.host.zoneId : undefined);
  const own = frame ? lines.find((l) => hostOf(l) === frame.zoneId) : undefined;
  const orphans = lines.filter((l) => l !== own);
  return (
    <div className={cardClass} data-testid="light-lines-cove">
      <div className="flex min-w-0 items-center justify-between gap-3">
        <div className="min-w-0">
          <p className="text-sm font-medium">{t('editor.lightLines.type.COVE')}</p>
          {frame && <p className="text-xs text-ink-500">{t(`editor.lightLines.frame.${frame.zoneId === undefined ? 'room' : 'preset'}`)}</p>}
        </div>
        {frame && (
          <button
            type="button"
            role="switch"
            aria-checked={own !== undefined}
            aria-label={t('editor.lightLines.type.COVE')}
            data-testid="light-lines-cove-switch"
            // A stored line can always be switched off, even after the lip is gone.
            disabled={!frame.hasLip && !own}
            onClick={() => setNotice(setCove(frame.zoneId, own === undefined))}
            className={cn('min-h-11 min-w-11 shrink-0 rounded-full px-3 text-xs font-medium disabled:opacity-50', own ? 'bg-amber-400 text-ink-950' : 'bg-ink-200 text-ink-600')}
          >
            {own ? t('editor.on') : t('editor.off')}
          </button>
        )}
      </div>
      {!frame?.hasLip && (
        <p className="mt-1.5 text-xs text-ink-700" data-testid="light-lines-no-lip">
          {t('editor.lightLines.coveNoLip')}
        </p>
      )}
      <Refusal notice={notice ?? (own ? issueOf(own.id) : null)} />
      {orphans.map((line) => (
        <div key={line.id} className="mt-2" data-testid="light-lines-orphan">
          <p className="text-xs text-ink-700">{t('editor.lightLines.frame.missing')}</p>
          <Refusal notice={issueOf(line.id)} />
          <button type="button" onClick={() => removeLine(line.id)} className={cn(dangerClass, 'mt-1.5', PRESS)}>
            {t('editor.lightLines.remove')}
          </button>
        </div>
      ))}
    </div>
  );
}

function GapCard({ lines, issueOf }: { lines: GapLine[]; issueOf: (id: string) => LineNotice | null }) {
  const { t } = useTranslation();
  const room = useEditorStore((s) => s.room);
  const [openId, setOpenId] = useState<string | null>(null);
  const [picking, setPicking] = useState(false);
  const [edge, setEdge] = useState<LightLineEdge>('CEILING');
  // A refused spec, adjusted here and then added (a new gap) or applied (an edit of the open one).
  const [draft, setDraft] = useState<GapSpec | null>(null);
  const [notice, setNotice] = useState<LineNotice | null>(null);
  const wallNumber = (wallId: string) => (room?.walls?.findIndex((w) => w.id === wallId) ?? -1) + 1;
  const open = lines.find((l) => l.id === openId);
  // An undo can take the edited line away under its draft.
  const spec = openId && !open ? null : (draft ?? (open ? specOf(open) : null));

  const reset = (id: string | null) => {
    setOpenId(id);
    setPicking(false);
    setDraft(null);
    setNotice(null);
  };
  const add = (next: GapSpec) => {
    const made = createGap(next);
    if ('id' in made) return reset(made.id);
    setPicking(false);
    setOpenId(null);
    setDraft(next);
    setNotice(made.notice);
  };
  const onPick = (ref: KitchenRunWallRef) => {
    const { room: now, scene } = useEditorStore.getState();
    if (!now || !scene || !('wallId' in ref)) return;
    // The same wall and edge again opens that line: two on top of each other would only double the price.
    const same = lines.find((l) => l.host.wallId === ref.wallId && l.host.edge === edge);
    if (same) return reset(same.id);
    const span = defaultGapSpan(now, scene, ref.wallId, edge);
    if (!span) {
      // No ceiling groove under a frame, on any wall: its text points to the cove.
      setNotice({ code: edge === 'CEILING' && underFrame(now, scene) ? 'LIGHT_LINE_UNDER_FRAME' : 'wallFull' });
      return;
    }
    add({ wallId: ref.wallId, edge, ...span });
  };
  const change = (patch: Parameters<typeof patchGap>[1]) => {
    if (!spec) return;
    const next = patchGap(spec, patch);
    if (draft) {
      setDraft(next);
      setNotice(null);
    } else if (open) {
      // A refused edit stays as a draft: a stored invalid line may need several steps to become valid.
      const refused = setGap(open.id, next);
      setNotice(refused);
      if (refused) setDraft(next);
    }
  };
  const apply = () => {
    if (!open || !draft) return;
    const refused = setGap(open.id, draft);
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
  const shown = notice ?? (open && !draft ? issueOf(open.id) : null);

  return (
    <div className={cardClass} data-testid="light-lines-gap">
      <p className="text-sm font-medium">{t('editor.lightLines.type.SHADOW_GAP')}</p>
      <span id="light-lines-edge" className="sr-only">
        {t('editor.lightLines.edge.title')}
      </span>
      {lines.length > 0 && (
        <div className="mt-2 flex flex-wrap gap-2">
          {lines.map((line, i) => (
            <button
              key={line.id}
              type="button"
              aria-pressed={line.id === open?.id}
              data-testid={`light-lines-gap-${i + 1}`}
              onClick={() => reset(line.id === open?.id ? null : line.id)}
              className={cn('h-11 rounded-full px-4 text-[13px] font-medium', line.id === open?.id ? 'bg-ink-950 text-white' : 'border border-ink-200 text-ink-950', PRESS)}
            >
              {t('editor.lightLines.gap.chip', { n: i + 1, wall: wallNumber(line.host.wallId) || t('editor.lightLines.gap.wallGone'), edge: t(`editor.lightLines.edge.${line.host.edge}`) })}
            </button>
          ))}
        </div>
      )}
      {picking ? (
        <div className="mt-2" data-testid="light-lines-pick">
          {edgeChips(edge, (e) => {
            setEdge(e);
            setNotice(null);
          })}
          <p className="my-2 text-xs text-ink-700">{t('editor.lightLines.gap.pick')}</p>
          <KitchenPlanPicker picks={[]} onToggle={onPick} compact roomWallsOnly />
          <button type="button" onClick={() => reset(null)} className={cn('mt-2 h-11 w-full rounded-full border border-ink-200 text-[13px] font-medium', PRESS)}>
            {t('editor.lightLines.gap.cancel')}
          </button>
        </div>
      ) : (
        <button
          type="button"
          data-testid="light-lines-gap-new"
          onClick={() => {
            reset(null);
            setPicking(true);
          }}
          className={cn('mt-2 h-11 rounded-full border border-dashed border-ink-300 px-4 text-[13px] font-medium text-emerald-700', PRESS)}
        >
          + {t('editor.lightLines.gap.new')}
        </button>
      )}
      {shown?.code === 'wallFull' ? (
        <p role="alert" data-testid="light-lines-notice" data-code="wallFull" className="mt-2 rounded-xl bg-danger-50 px-3 py-2 text-xs text-danger-600">
          {t('editor.lightLines.gap.wallFull')}
        </p>
      ) : (
        <Refusal notice={shown} />
      )}
      {spec && (
        <div className="mt-2 space-y-1.5 rounded-xl bg-ink-50 p-2" data-testid="light-lines-gap-open">
          <p className="text-[13px] text-ink-950">{wallNumber(spec.wallId) ? t('editor.kitchen.pick.wall', { n: wallNumber(spec.wallId) }) : t('editor.lightLines.gap.wallGone')}</p>
          {edgeChips(spec.edge, (e) => change({ edge: e }))}
          <CmStepper label={t('editor.lightLines.gap.from')} value={cmOf(spec.from)} testId="light-lines-from" onStep={(d) => change({ from: spec.from + d / 100 })} />
          <CmStepper label={t('editor.lightLines.gap.to')} value={cmOf(spec.to)} testId="light-lines-to" onStep={(d) => change({ to: spec.to + d / 100 })} />
          {draft && (
            <button
              type="button"
              data-testid={open ? 'light-lines-apply' : 'light-lines-add'}
              onClick={() => (open ? apply() : add(draft))}
              className={cn('h-11 w-full rounded-full bg-ink-950 text-[13px] font-semibold text-white', PRESS)}
            >
              {t(`editor.lightLines.${open ? 'apply' : 'add'}`)}
            </button>
          )}
          {open && (
            <button
              type="button"
              data-testid="light-lines-remove"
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
