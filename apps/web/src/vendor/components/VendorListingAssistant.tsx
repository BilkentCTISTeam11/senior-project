import { useQueryClient } from '@tanstack/react-query';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { api, isApiError } from '../../api/client';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { TextArea } from '../../components/ui/Field';
import { planKey, type PlanOverview, useVendorPlan } from '../account.api';

export interface ListingDraft {
  description: string;
  colours: string[];
  styleTags: string[];
  materials: string[];
  categoryNote?: string;
  usage: { used: number; limit: number };
}

const ERROR_KEYS: Record<string, string> = {
  VENDOR_AI_QUOTA: 'quota',
  AI_NOT_ENABLED: 'off',
  AI_NOT_CONFIGURED: 'notConfigured',
  AI_UNAVAILABLE: 'network',
  AI_INVALID_OUTPUT: 'invalidOutput',
  AI_OUTPUT_FAILED: 'invalidOutput',
};

/** Drafts only change the editor through the explicit apply callbacks; this panel never saves a product. */
export function VendorListingAssistant({ productId, draft, onDraft, onApplyDescription, onApplyTags }: {
  productId?: string;
  draft: ListingDraft | null;
  onDraft: (draft: ListingDraft) => void;
  onApplyDescription: (description: string) => void;
  onApplyTags: (tags: Pick<ListingDraft, 'materials' | 'colours' | 'styleTags'>) => void;
}) {
  const { t } = useTranslation();
  const plan = useVendorPlan();
  const queryClient = useQueryClient();
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState<string>();
  // The form lives on the Basic tab, so applying shows a confirmation here; editing the draft again clears it.
  const [applied, setApplied] = useState<{ description: boolean; tags: boolean }>({ description: false, tags: false });
  const editDraft = (next: ListingDraft) => {
    setApplied({ description: false, tags: false });
    onDraft(next);
  };
  const quota = plan.data?.usage.find((item) => item.key === 'ai') ?? draft?.usage;
  const blocked = quota?.limit === 0 ? 'off' : quota && quota.limit !== null && quota.used >= quota.limit ? 'quota' : undefined;
  const reason = !productId ? t('vendorProducts.ai.saveFirst') : blocked ? t(`vendorProducts.ai.errors.${blocked}`) : undefined;

  const generate = async () => {
    if (!productId || loading || reason) return;
    setLoading(true);
    setError(undefined);
    try {
      const result = await api<ListingDraft>(`/vendor/products/${productId}/ai/listing-draft`, { method: 'POST', body: {} });
      // Publish the successful call's quota immediately; subsequent plan reads can supersede it
      // after an upgrade, usage in another tab, or the start of a new month.
      queryClient.setQueryData<PlanOverview>(planKey, (current) => current ? {
        ...current,
        usage: current.usage.map((item) => item.key === 'ai' ? { key: 'ai', ...result.usage } : item),
      } : undefined);
      setApplied({ description: false, tags: false });
      onDraft(result);
      void plan.refetch();
    } catch (cause) {
      setError(isApiError(cause) ? ERROR_KEYS[cause.code] ?? 'network' : 'network');
      if (isApiError(cause) && ['VENDOR_AI_QUOTA', 'AI_NOT_ENABLED'].includes(cause.code)) void plan.refetch();
    } finally {
      setLoading(false);
    }
  };

  return (
    <Card className="space-y-4 p-5 lg:[column-span:all]">
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div>
          <h2 className="font-semibold text-ink-900">{t('vendorProducts.tabs.ai')}</h2>
          <p className="mt-1 text-sm text-ink-500" aria-live="polite">
            {quota ? t('vendorProducts.ai.usage', { used: quota.used, limit: quota.limit }) : t(plan.isError ? 'vendorProducts.ai.usageUnavailable' : 'vendorProducts.ai.usageLoading')}
          </p>
        </div>
        <Button type="button" loading={loading} disabled={Boolean(reason) || plan.isPending} title={reason} onClick={() => void generate()}>
          {t(loading ? 'vendorProducts.ai.loading' : 'vendorProducts.ai.generate')}
        </Button>
      </div>
      {reason && <Alert>{reason}</Alert>}
      {error && <Alert tone="danger">{t(`vendorProducts.ai.errors.${error}`)}</Alert>}
      <p className="text-sm text-ink-500">{t('vendorProducts.ai.saveHint')}</p>
      {draft && (
        <div className="space-y-4">
          {draft.categoryNote && <Alert tone="warning">{draft.categoryNote}</Alert>}
          <TextArea label={t('vendorProducts.ai.description')} rows={8} maxLength={1200} value={draft.description}
            onChange={(event) => editDraft({ ...draft, description: event.target.value })} />
          <Button type="button" variant="secondary" onClick={() => {
            onApplyDescription(draft.description);
            setApplied((current) => ({ ...current, description: true }));
          }}>
            {t('vendorProducts.ai.applyDescription')}
          </Button>
          {applied.description && <Alert tone="success">{t('vendorProducts.ai.appliedDescription')}</Alert>}
          <div className="grid gap-4 md:grid-cols-3">
            {(['colours', 'materials', 'styleTags'] as const).map((field) => (
              <div key={field}>
                <h3 className="mb-2 text-sm font-medium text-ink-700">{t(`vendorProducts.fields.${field}`)}</h3>
                <ul className="flex flex-wrap gap-2">
                  {draft[field].map((value) => (
                    <li key={value}>
                      <button type="button" aria-label={t('vendorProducts.actions.removeChip', { value })}
                        onClick={() => editDraft({ ...draft, [field]: draft[field].filter((item) => item !== value) })}
                        className="rounded-full bg-ink-100 px-3 py-1 text-sm text-ink-700 hover:bg-ink-200">
                        {value} <span aria-hidden>×</span>
                      </button>
                    </li>
                  ))}
                </ul>
              </div>
            ))}
          </div>
          <Button type="button" variant="secondary" onClick={() => {
            onApplyTags(draft);
            setApplied((current) => ({ ...current, tags: true }));
          }}>
            {t('vendorProducts.ai.applyTags')}
          </Button>
          {applied.tags && <Alert tone="success">{t('vendorProducts.ai.appliedTags')}</Alert>}
        </div>
      )}
    </Card>
  );
}
