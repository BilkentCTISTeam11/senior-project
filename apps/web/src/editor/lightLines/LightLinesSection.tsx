import { useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { LightLine } from '@keyif/scene-schema';
import { cn } from '../../lib/cn';
import { useEditorStore } from '../editor.store';
import { PRESS } from '../KitchenControls';
import { appliedFrame, isCoveAt, lightLinesOf, lineIssues, removeLine, setCove, type AppliedFrame, type LineNotice } from './lightLineActions';
import { cardClass, dangerClass, Refusal } from './lineParts';
import { SlotCard } from './SlotCard';
import { StairLightCard } from './StairLightCard';
import { WallLineCard } from './WallLineCard';

/**
 * CV3-11 §9 S5: "Gizli aydınlatma hatları" of the lights sheet: the cove of the ceiling frame, the ceiling slots, the shadow gaps and
 * washers of the walls, the stair step light. §10: cove and slot need `features.lightLines` and design zones; the wall-hosted ones also wall treatments and design walls.
 */
export function LightLinesSection({ className }: { className?: string }) {
  const { t } = useTranslation();
  const room = useEditorStore((s) => s.room);
  const scene = useEditorStore((s) => s.scene);
  const baseline = useEditorStore((s) => s.designZonesBaseline);
  const cove = useEditorStore((s) => s.lightLinesEnabled && s.designZonesEnabled);
  const walls = useEditorStore((s) => s.lightLinesEnabled && s.designZonesEnabled && s.wallTreatmentsEnabled && s.designWallsEnabled);
  const issues = useMemo(() => (room && scene ? lineIssues(room, scene, baseline) : []), [room, scene, baseline]);
  const frame = useMemo(() => (room && scene ? appliedFrame(room, scene) : null), [room, scene]);
  if (!room || !scene || (!cove && !walls)) return null;
  const lines = lightLinesOf(scene.designZones ?? []);
  const issueOf = (id: string): LineNotice | null => {
    const issue = issues.find((i) => i.zoneIds[0] === id);
    return issue ? { code: issue.code, params: issue.details } : null;
  };
  return (
    <section className={cn('space-y-2', className)} data-testid="light-lines">
      <p className="text-sm font-semibold">{t('editor.lightLines.title')}</p>
      {cove && <CoveCard frame={frame} lines={lines.filter((l) => l.type === 'COVE')} issueOf={issueOf} />}
      {cove && <SlotCard all={lines} issueOf={issueOf} />}
      {walls && <WallLineCard type="SHADOW_GAP" all={lines} issueOf={issueOf} />}
      {walls && <WallLineCard type="WASHER" all={lines} issueOf={issueOf} />}
      {cove && <StairLightCard />}
    </section>
  );
}

/** GENEL-28: "Kartonpiyer LED" has two places on a ceiling frame, each with its own switch: the lip at the end and the gap between two steps. */
function CoveCard({ frame, lines, issueOf }: { frame: AppliedFrame | null; lines: LightLine[]; issueOf: (id: string) => LineNotice | null }) {
  const { t } = useTranslation();
  const at = (gap?: 1) => (frame ? lines.find((l) => isCoveAt(l, frame.zoneId, gap)) : undefined);
  const lip = at();
  const between = at(1);
  const orphans = lines.filter((l) => l !== lip && l !== between);
  return (
    <div className={cardClass} data-testid="light-lines-cove">
      <p className="text-sm font-medium">{t('editor.lightLines.type.COVE')}</p>
      {frame && <p className="text-xs text-ink-500">{t(`editor.lightLines.frame.${frame.zoneId === undefined ? 'room' : 'preset'}`)}</p>}
      <CovePlace place="LIP" frame={frame} own={lip} inSteps={frame?.hasLip ?? false} issueOf={issueOf} />
      <CovePlace place="GAP" frame={frame} own={between} inSteps={frame?.hasGap ?? false} issueOf={issueOf} />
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

const PLACES = {
  LIP: { gap: undefined, switchId: 'light-lines-cove-switch', hintId: 'light-lines-no-lip', hint: 'editor.lightLines.coveNoLip' },
  GAP: { gap: 1, switchId: 'light-lines-cove-gap-switch', hintId: 'light-lines-no-gap', hint: 'editor.lightLines.coveNoGap' },
} as const;

/** One place of the cove LED: its name and switch (only with a frame), what the frame needs when it has no such place, and why a stored line is dark. */
function CovePlace({ place, frame, own, inSteps, issueOf }: { place: keyof typeof PLACES; frame: AppliedFrame | null; own: LightLine | undefined; inSteps: boolean; issueOf: (id: string) => LineNotice | null }) {
  const { t } = useTranslation();
  const [notice, setNotice] = useState<LineNotice | null>(null);
  const { gap, switchId, hintId, hint } = PLACES[place];
  const name = t(`editor.lightLines.place.${place}`);
  const possible = inSteps && frame?.fits === true;
  return (
    <div className="mt-2">
      {frame && (
        <div className="flex min-w-0 items-center justify-between gap-3">
          <p className="min-w-0 text-[13px]">{name}</p>
          <button
            type="button"
            role="switch"
            aria-checked={own !== undefined}
            aria-label={`${t('editor.lightLines.type.COVE')}: ${name}`}
            data-testid={switchId}
            // A stored line can always be switched off, even after its place is gone.
            disabled={!possible && !own}
            onClick={() => setNotice(setCove(frame.zoneId, own === undefined, gap))}
            className={cn('min-h-11 min-w-11 shrink-0 rounded-full px-3 text-xs font-medium disabled:opacity-50', own ? 'bg-amber-400 text-ink-950' : 'bg-ink-200 text-ink-600')}
          >
            {own ? t('editor.on') : t('editor.off')}
          </button>
        </div>
      )}
      {!possible && (
        <p className="mt-1.5 text-xs text-ink-700" data-testid={hintId}>
          {t(inSteps ? 'editor.lightLines.coveNoRoom' : hint)}
        </p>
      )}
      <Refusal notice={notice ?? (own ? issueOf(own.id) : null)} />
    </div>
  );
}
