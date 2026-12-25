import { useTranslation } from 'react-i18next';
import { formatPrice } from '../../catalog/catalog.api';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { useMe } from '../../auth/auth.api';
import { aiErrorView } from '../ai/aiErrors';
import { useAiStore } from '../ai/ai.store';
import { checkDesignVersion } from '../conflict/versionCheck';
import { AiUpsell, useAiAllowance, usePlansCta } from './AiUpsell';

/** The error state: the text, one primary action and, for unknown outcomes, "Sonra getir". The editor is unlocked here. */
export function AiError({ onClose }: { onClose?: () => void } = {}) {
  const { t } = useTranslation();
  const failure = useAiStore((s) => s.error);
  const retrySame = useAiStore((s) => s.retrySame);
  const renew = useAiStore((s) => s.renew);
  const later = useAiStore((s) => s.later);
  const backToForm = useAiStore((s) => s.backToForm);
  const setForm = useAiStore((s) => s.setForm);
  const allowance = useAiAllowance();
  const openPlans = usePlansCta();
  const limit = useEditorLimit();
  if (!failure) return null;
  const view = aiErrorView(t, failure.error, failure.klass, limit);
  const { action } = view;
  // GENEL-15: a design that was saved elsewhere is loaded, or its conflict notice opens; a page reload would drop the unsaved work here.
  const reload = () => {
    if (view.code === 'VERSION_CONFLICT' && checkDesignVersion()) backToForm();
    else window.location.reload();
  };
  const keepsEntry = view.kind !== 'definitive' || action === 'retry';

  return (
    <div className="space-y-3" data-testid="ai-error">
      <Alert tone="danger">
        <p>{view.text}</p>
      </Alert>
      {action === 'upsell' && (
        <AiUpsell kind={view.code === 'FEATURE_NOT_IN_PLAN' || !allowance.enabled ? 'noPlan' : 'empty'} />
      )}
      <div className="flex flex-wrap gap-2">
        {action === 'retry' && (
          <Button type="button" className="min-h-11" onClick={retrySame} data-testid="ai-retry">
            {t('editor.ai.resume.retry')}
          </Button>
        )}
        {action === 'renew' && (
          <Button type="button" className="min-h-11" onClick={renew} data-testid="ai-renew">
            {t('editor.ai.error.renew')}
          </Button>
        )}
        {action === 'reload' && (
          <Button type="button" className="min-h-11" onClick={reload}>
            {t('editor.reload')}
          </Button>
        )}
        {action === 'plans' && (
          <Button type="button" className="min-h-11" onClick={openPlans}>
            {t('editor.ai.upsell.cta')}
          </Button>
        )}
        {action === 'setBudget' && view.minimumTotal !== undefined && (
          <Button
            type="button"
            className="min-h-11"
            onClick={() => {
              setForm({ max: Math.ceil(view.minimumTotal!) });
              backToForm();
            }}
          >
            {t('editor.ai.error.setBudget', { min: formatPrice(view.minimumTotal) })}
          </Button>
        )}
        {action !== 'reload' && (
          <Button type="button" variant="secondary" className="min-h-11" onClick={backToForm} data-testid="ai-back">
            {action === 'edit' ? t('editor.ai.error.edit') : t('editor.ai.error.back')}
          </Button>
        )}
        {action === 'reload' && onClose && (
          <Button type="button" variant="secondary" className="min-h-11" onClick={onClose} data-testid="ai-close">
            {t('editor.ai.progress.closePanel')}
          </Button>
        )}
        {keepsEntry && (action === 'retry' || view.kind === 'unknown') && (
          <Button type="button" variant="ghost" className="min-h-11" onClick={later} data-testid="ai-later">
            {t('editor.ai.resume.later')}
          </Button>
        )}
      </div>
    </div>
  );
}

function useEditorLimit(): number | null {
  const me = useMe();
  return me.data?.entitlements.placementsPerDesign.limit ?? null;
}
