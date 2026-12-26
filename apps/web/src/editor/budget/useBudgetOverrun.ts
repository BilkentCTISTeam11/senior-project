import { useTranslation } from 'react-i18next';
import { priceFormat } from '../../catalog/catalog.api';
import { budgetStatus, useBudget } from './budget';

/** The overrun sentence of a design ("₺1.200 over budget"), or null while there is nothing to warn about. */
export function useBudgetOverrun(designId: string | null, total: number | undefined, currency: string | undefined): string | null {
  const { t } = useTranslation();
  const budget = useBudget(designId);
  if (budget === null || total === undefined) return null;
  const status = budgetStatus(total, budget);
  return status.over ? t('editor.budget.over', { amount: priceFormat(currency ?? 'TRY', status.difference)(status.difference) }) : null;
}
