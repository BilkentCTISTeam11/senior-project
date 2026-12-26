import { Button } from '../../components/ui/Button';
import { useEditorStore } from '../editor.store';
import { electricalUi, useElectricalEdit } from './electrical.store';
import { selectPoint } from './electricalActions';
import { DeletedNotice, RefusedNotice } from './ElectricalNotices';
import { useElectricalTexts, useElectricalView } from './electricalView';

/** PRO-V2-12 §7: over the plan, the kind that is being placed, why a point cannot stand there, and the points under one tap. */
export function ElectricalPlanToolbar() {
  const shown = useEditorStore((s) => s.sheet === 'electrical' && s.electricalPlanEnabled && !s.readOnly && !s.presenting);
  return shown ? <Toolbar /> : null;
}

const box = 'pointer-events-auto flex flex-wrap items-center gap-2 rounded-2xl bg-ink-50/95 p-2 pl-3 text-sm text-ink-700 shadow-[0_6px_18px_rgba(26,23,20,0.16)] backdrop-blur';

function Toolbar() {
  const view = useElectricalView(), texts = useElectricalTexts(), { t } = texts;
  const placing = useElectricalEdit((s) => s.placing);
  const choices = useElectricalEdit((s) => s.choices);
  const refusal = useElectricalEdit((s) => s.place?.refusal ?? null);
  const points = view?.placed.filter((p) => choices.includes(p.id)) ?? [];
  return (
    // Beside the back button on the left and the tool rail on the right.
    <div className="pointer-events-none absolute left-3 right-[76px] top-[76px] z-10 flex flex-col items-start gap-2 md:left-8 md:right-[548px] md:top-[104px]" data-testid="electrical-toolbar">
      {placing && (
        <div className={box}>
          <span>{t('editor.electrical.placing', { kind: texts.kind(placing) })}</span>
          <Button type="button" size="sm" variant="secondary" className="min-h-11" onClick={electricalUi.cancel}>
            {t('common.cancel')}
          </Button>
        </div>
      )}
      {points.length > 1 && (
        <div role="group" aria-label={t('editor.electrical.which')} className={`${box} max-w-sm`} data-testid="electrical-choices">
          <span>{t('editor.electrical.which')}</span>
          {points.map((point, i) => (
            <Button key={point.id} type="button" size="sm" variant="secondary" autoFocus={i === 0} className="h-auto min-h-11 w-full justify-start whitespace-normal py-2 text-left" onClick={() => { selectPoint(point.id); texts.tell('plan', null, point.id); }}>
              {texts.point(point, view!)}
            </Button>
          ))}
        </div>
      )}
      <RefusedNotice from="plan" live={refusal} />
      <DeletedNotice from="plan" />
    </div>
  );
}
