import { useTranslation } from 'react-i18next';
import { formatDistance } from '../editor/ai/intentOutcome';
import type { PlanClauseView, PlanView } from '../editor/ai/planView';

const KNOWN_CLAUSES = new Set(['closer', 'farther', 'near', 'between', 'distance', 'displacement']);

/**
 * S2.3: one coordinated plan as the chat card shows it: the requested actions (target, mode, destination), what each action actually did
 * (moved distance or unchanged), which requirements are met and which are not, what could not be expressed, and why a plan did not apply.
 * Display only; the apply policy is not decided here.
 */
export function PlanSummary({ view, showReason = true }: { view: PlanView; showReason?: boolean }) {
  const { t, i18n } = useTranslation();
  const clauseText = (clause: PlanClauseView) => {
    const kind = KNOWN_CLAUSES.has(clause.kind) ? clause.kind : 'other';
    return t(`assistant.design.plan.clause.${kind}`, {
      ref: clause.ref ?? '', other: clause.other ?? '', direction: clause.direction ?? '', distance: clause.distanceM !== undefined ? formatDistance(clause.distanceM, i18n.language) : '',
    });
  };
  const met = view.requirements.filter((r) => r.status === 'satisfied').length;
  const unmet = view.requirements.length - met;
  return (
    <div data-testid="plan-summary" data-outcome={view.outcome ?? 'requested'} className="mt-3 space-y-2 text-sm text-ink-900">
      <ul data-testid="plan-actions" className="space-y-1.5">
        {view.actions.map((action) => (
          <li key={action.actionId} data-testid="plan-action-row" data-action-id={action.actionId} data-status={action.status ?? 'requested'} className="rounded-lg border border-ink-200 p-2">
            <span className="font-medium text-ink-950">{action.name}</span>
            <span className="text-ink-700"> · {t(`assistant.design.plan.mode.${action.mode}`)}: {action.destination.map(clauseText).join('; ')}</span>
            {action.status && (
              <span className="mt-1 flex flex-wrap items-center gap-x-3 text-xs text-ink-700">
                <span data-testid="plan-moved">{action.effect === 'moved' ? t('assistant.design.plan.moved', { distance: formatDistance(action.movedM ?? 0, i18n.language) }) : t('assistant.design.plan.unchanged')}</span>
                <span data-testid="plan-action-status" className={action.status === 'satisfied' ? 'font-semibold text-emerald-700' : 'font-semibold text-warning-800'}>{t(`assistant.design.plan.status.${action.status}`)}</span>
              </span>
            )}
          </li>
        ))}
      </ul>
      {view.requirements.length > 0 && (
        <div data-testid="plan-requirements">
          <p className="text-xs font-medium text-ink-700">{t('assistant.design.plan.requirements', { met, unmet })}</p>
          <ul className="mt-1 space-y-0.5 text-xs text-ink-700">
            {view.requirements.map((requirement) => (
              <li key={`${requirement.actionId}:${requirement.id}`} data-testid="plan-requirement" data-status={requirement.status}>
                {requirement.status === 'satisfied' ? t('assistant.design.plan.status.satisfied') : t('assistant.design.plan.status.unmet')}: {requirement.predicate}
              </li>
            ))}
          </ul>
        </div>
      )}
      {view.residual.some((r) => r.status === 'unsupported') && (
        <p data-testid="plan-unsupported" className="text-xs text-warning-800">{t('assistant.design.plan.unsupported', { items: view.residual.filter((r) => r.status === 'unsupported').map((r) => r.text).join('; ') })}</p>
      )}
      {view.residual.some((r) => r.status === 'deferred') && (
        <p data-testid="plan-deferred" className="text-xs text-warning-800">{t('assistant.design.plan.deferred', { items: view.residual.filter((r) => r.status === 'deferred').map((r) => r.text).join('; ') })}</p>
      )}
      {showReason && view.reasonKey && <p data-testid="plan-reason" className="text-xs font-medium text-warning-800">{t(view.reasonKey)}</p>}
    </div>
  );
}
