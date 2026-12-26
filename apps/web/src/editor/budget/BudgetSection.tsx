import { AlertTriangle } from 'lucide-react';
import { useId, useState, type FormEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { priceFormat } from '../../catalog/catalog.api';
import { Button } from '../../components/ui/Button';
import { budgetStatus, parseBudget, useBudget, writeBudget } from './budget';

/**
 * The owner's budget target under the grand total of the cost sheet: enter, change, clear; what is left, or by how much the
 * total is over. Mount it keyed by the design so a half-typed figure never moves to another design.
 */
export function BudgetSection({ designId, total, currency, hasUncounted, hasUnpriced }: {
  designId: string;
  total: number;
  currency: string;
  /** The sheet shows estimates or quote-only parts, which the grand total does not hold. */
  hasUncounted: boolean;
  hasUnpriced: boolean;
}) {
  const { t } = useTranslation();
  const id = useId();
  const budget = useBudget(designId);
  const [draft, setDraft] = useState<string | null>(null);
  const [invalid, setInvalid] = useState(false);
  const status = budget === null ? null : budgetStatus(total, budget);
  const commit = () => {
    if (draft === null) return;
    const value = draft.trim() === '' ? null : parseBudget(draft);
    if (draft.trim() !== '' && value === null) return setInvalid(true);
    writeBudget(designId, value);
    setDraft(null);
    setInvalid(false);
  };
  const submit = (event: FormEvent) => {
    event.preventDefault();
    commit();
  };
  const money = status ? priceFormat(currency, status.difference)(status.difference) : '';
  return (
    <section className="mt-3 rounded-xl bg-white p-3.5 ring-1 ring-ink-200" data-testid="cost-budget">
      <form onSubmit={submit} className="flex flex-wrap items-center gap-2" noValidate>
        <label htmlFor={id} className="mr-auto text-sm font-semibold">{t('editor.budget.label')}</label>
        <input
          id={id}
          data-testid="cost-budget-input"
          inputMode="numeric"
          autoComplete="off"
          placeholder={t('editor.budget.placeholder')}
          value={draft ?? (budget === null ? '' : String(budget))}
          aria-invalid={invalid || undefined}
          aria-describedby={invalid ? `${id}-error` : undefined}
          onChange={(e) => {
            setDraft(e.target.value);
            setInvalid(false);
          }}
          onBlur={commit}
          className="min-h-11 w-28 rounded-lg border border-ink-200 px-2 text-right text-sm tabular-nums"
        />
        {budget !== null && (
          <Button
            type="button"
            size="sm"
            variant="ghost"
            className="ml-auto"
            onClick={() => {
              writeBudget(designId, null);
              setDraft(null);
              setInvalid(false);
            }}
          >
            {t('editor.budget.clear')}
          </Button>
        )}
      </form>
      {invalid && <p id={`${id}-error`} role="alert" className="mt-1.5 text-xs text-danger-600">{t('editor.budget.invalid')}</p>}
      {/* Always mounted, so a screen reader hears the overrun appear and go. */}
      <div role="status" className="empty:hidden">
        {status && (status.over ? (
          <p className="mt-2 flex items-start gap-2 rounded-lg bg-warning-600/10 p-2 text-sm font-semibold text-warning-600" data-testid="cost-budget-over">
            <AlertTriangle className="mt-0.5 size-4 shrink-0" aria-hidden />
            {t('editor.budget.over', { amount: money })}
          </p>
        ) : (
          <p className="mt-2 text-sm text-ink-700" data-testid="cost-budget-remaining">{t('editor.budget.remaining', { amount: money })}</p>
        ))}
      </div>
      {budget !== null && hasUncounted && <p className="mt-1.5 text-xs text-ink-500" data-testid="cost-budget-uncounted">{t('editor.budget.uncounted')}</p>}
      {budget !== null && hasUnpriced && <p className="mt-1.5 text-xs text-ink-500" data-testid="cost-budget-unpriced">{t('editor.budget.unpriced')}</p>}
    </section>
  );
}
