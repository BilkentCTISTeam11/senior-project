import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { formatPrice } from '../catalog/catalog.api';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card, SectionLabel } from '../components/ui/Card';
import { Select, TextArea } from '../components/ui/Field';
import { showToast } from '../components/ui/Toast';
import { toErrorText } from '../lib/errorText';
import {
  useQuotePreview,
  useQuoteRequests,
  useSendQuoteRequest,
  type ProjectDetail,
  type QuoteSkipped,
} from './projects.api';

const NOTE_MAX = 1000;

/**
 * PRO-V1-6 (docs/tasks/pro/PRO-V1-6-bulk-quote-request.md): "Teklif iste". One click sends one request per vendor of a design
 * set; the list below shows each vendor's request as sent or answered, with a link to the conversation.
 */
export function QuoteRequestCard({ project }: { project: ProjectDetail }) {
  const { t, i18n } = useTranslation();
  const requests = useQuoteRequests(project.id);
  return (
    <Card className="p-4" data-testid="project-quote-requests">
      <SectionLabel>{t('projects.quote.title')}</SectionLabel>
      <p className="mt-1 text-sm text-ink-500">{t('projects.quote.hint')}</p>
      <SendForm project={project} />
      {requests.isError && (
        <Alert tone="danger" className="mt-3">
          {toErrorText(t, requests.error)}
        </Alert>
      )}
      {requests.data && requests.data.length > 0 && (
        <div className="mt-4 space-y-3" data-testid="quote-request-list">
          {requests.data.map((r) => (
            <section key={r.id} className="rounded-xl border border-ink-200 bg-white">
              <p className="border-b border-ink-200 px-3 py-2 text-xs text-ink-500">
                {t('projects.quote.sentAt', {
                  date: new Date(r.createdAt).toLocaleString(i18n.resolvedLanguage ?? i18n.language),
                })}
              </p>
              <ul className="divide-y divide-ink-200">
                {r.threads.map((th) => (
                  <li
                    key={th.threadId}
                    className="flex flex-wrap items-center justify-between gap-2 px-3 py-2"
                  >
                    <div className="min-w-0">
                      <p className="truncate font-semibold">{th.vendorName}</p>
                      <p className="text-xs text-ink-500">
                        {t('projects.quote.items', { count: th.itemCount })} ·{' '}
                        {formatPrice(th.total, th.currency)}
                      </p>
                    </div>
                    <div className="flex items-center gap-2">
                      <span
                        className={
                          th.status === 'ANSWERED'
                            ? 'rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-700'
                            : 'rounded-full bg-ink-100 px-2 py-0.5 text-xs font-semibold text-ink-600'
                        }
                        data-testid="quote-status"
                      >
                        {t(`projects.quote.status.${th.status}`)}
                      </span>
                      <Link
                        to={`/messages/${th.threadId}`}
                        className="text-sm font-semibold text-emerald-700"
                      >
                        {t('projects.quote.openThread')}
                      </Link>
                    </div>
                  </li>
                ))}
              </ul>
              {r.skipped.length > 0 && <SkippedList skipped={r.skipped} className="px-3 pb-2" />}
            </section>
          ))}
        </div>
      )}
    </Card>
  );
}

function SendForm({ project }: { project: ProjectDetail }) {
  const { t } = useTranslation();
  const sets = project.homes.flatMap((h) => h.designSets.map((s) => ({ ...s, homeName: h.name })));
  const [setId, setSetId] = useState(sets[0]?.id ?? '');
  const [note, setNote] = useState('');
  const [error, setError] = useState<string | null>(null);
  const chosen = sets.find((s) => s.id === setId) ?? sets[0];
  const preview = useQuotePreview(project.id, chosen?.id ?? null);
  const send = useSendQuoteRequest(project.id);

  if (sets.length === 0)
    return <p className="mt-3 text-sm text-ink-500">{t('projects.quote.noSets')}</p>;

  const submit = async () => {
    if (!chosen) return;
    setError(null);
    try {
      const done = await send.mutateAsync({
        homeDesignId: chosen.id,
        note: note.trim() || undefined,
      });
      showToast(t('projects.quote.sent', { count: done.threads.length }));
      setNote('');
      void preview.refetch();
    } catch (e) {
      setError(toErrorText(t, e, 'projects.quote'));
    }
  };

  const vendors = preview.data?.vendors ?? [];
  return (
    <div className="mt-3 space-y-3">
      <Select
        label={t('projects.quote.set')}
        value={chosen?.id ?? ''}
        onChange={(e) => setSetId(e.target.value)}
      >
        {sets.map((s) => (
          <option key={s.id} value={s.id}>{`${s.homeName} · ${s.name}`}</option>
        ))}
      </Select>
      {preview.isPending && <p className="text-sm text-ink-500">{t('common.loading')}</p>}
      {preview.isError && <Alert tone="danger">{toErrorText(t, preview.error)}</Alert>}
      {preview.data && (
        <div className="space-y-2" data-testid="quote-preview">
          {vendors.length > 0 ? (
            <>
              <p className="text-sm font-medium">
                {t('projects.quote.willSend', { count: vendors.length })}
              </p>
              <ul className="space-y-1 text-sm">
                {vendors.map((v) => (
                  <li key={v.vendorName} className="flex justify-between gap-2">
                    <span className="truncate">{v.vendorName}</span>
                    <span className="shrink-0 text-ink-500">
                      {t('projects.quote.items', { count: v.itemCount })} ·{' '}
                      {formatPrice(v.total, preview.data.currency)}
                    </span>
                  </li>
                ))}
              </ul>
              {preview.data.professional && (
                <p className="text-xs text-emerald-700">{t('projects.quote.professionalNote')}</p>
              )}
            </>
          ) : (
            <p className="text-sm text-ink-500">{t('projects.quote.nobody')}</p>
          )}
          {preview.data.skipped.length > 0 && <SkippedList skipped={preview.data.skipped} />}
          <p className="text-xs text-ink-500">{t('projects.quote.privacy')}</p>
        </div>
      )}
      {vendors.length > 0 && (
        <TextArea
          label={t('projects.quote.note')}
          value={note}
          maxLength={NOTE_MAX}
          onChange={(e) => setNote(e.target.value)}
        />
      )}
      {error && <Alert tone="danger">{error}</Alert>}
      {vendors.length > 0 && (
        <Button
          onClick={() => void submit()}
          loading={send.isPending}
          disabled={send.isPending}
          data-testid="quote-send"
        >
          {t('projects.quote.send', { count: vendors.length })}
        </Button>
      )}
    </div>
  );
}

function SkippedList({ skipped, className = '' }: { skipped: QuoteSkipped[]; className?: string }) {
  const { t } = useTranslation();
  return (
    <div className={className}>
      <p className="mt-2 text-xs font-medium text-ink-600">{t('projects.quote.skippedTitle')}</p>
      <ul className="text-xs text-ink-500">
        {skipped.map((s, i) => (
          <li key={i}>{`${s.vendorName}: ${t(`projects.quote.skip.${s.reason}`)}`}</li>
        ))}
      </ul>
    </div>
  );
}
