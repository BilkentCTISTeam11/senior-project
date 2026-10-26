import { useMutation } from '@tanstack/react-query';
import { Eye, EyeOff } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate, useParams } from 'react-router';
import { VENDOR_REASONS, type ReasonCode } from '../../admin/api';
import { AdminCard } from '../../admin/components/AdminCard';
import { AdminPage } from '../../admin/components/AdminPage';
import { DecisionModal } from '../../admin/components/DecisionModal';
import { EmptyState, ErrorState } from '../../admin/components/StateViews';
import { StatusChip } from '../../admin/components/StatusChip';
import { VendorDecisionModal } from '../../admin/components/VendorDecision';
import { VendorChecklist } from '../../admin/components/VendorReviewParts';
import { formatDate } from '../../admin/format';
import { adminButton, adminControl } from '../../admin/styles';
import {
  type AdminVendorDetail,
  fetchDocumentLink,
  fetchNextApplication,
  useRequestDocuments,
  useVendorDetail,
  type VendorDocumentMeta,
} from '../../admin/vendors.api';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { LocationMap } from '../../vendor/components/LocationMap';
import { AdminWrite } from '../../admin/components/AdminWrite';

/** A27 Başvuru Belge ve Konum İncelemesi [FR-ADM-01]: documents, location check, checklist and the decision. */
export function AdminVendorReviewPage() {
  const { id } = useParams<{ id: string }>();
  const { t } = useTranslation();
  const navigate = useNavigate();
  const detail = useVendorDetail(id);
  const next = useMutation({
    mutationFn: () => fetchNextApplication(id),
    onSuccess: (res) => res.id && navigate(`/admin/vendors/${res.id}/review`),
  });

  const actions = (
    <Button variant="primary" className={adminButton.primary} loading={next.isPending} onClick={() => next.mutate()}>
      {t('admin.vendorReview.documents.next')}
    </Button>
  );

  if (detail.isPending) {
    return (
      <AdminPage title={t('admin.vendorReview.documents.title')} actions={actions}>
        <p className="text-ink-500" role="status">
          {t('common.loading')}
        </p>
      </AdminPage>
    );
  }
  if (detail.isError) {
    return (
      <AdminPage title={t('admin.vendorReview.documents.title')} actions={actions}>
        <ErrorState error={detail.error} onRetry={() => void detail.refetch()} />
      </AdminPage>
    );
  }
  const vendor = detail.data;
  return (
    <AdminPage
      title={t('admin.vendorReview.documents.title')}
      description={`${vendor.companyName} · ${t('admin.vendorReview.documents.subtitle')}`}
      actions={actions}
    >
      {next.isSuccess && next.data.id === null && (
        <p className="text-sm text-ink-500" role="status">
          {t('admin.vendorReview.documents.queueEmpty')}
        </p>
      )}
      <div className="grid gap-6 lg:grid-cols-[1.1fr_1fr]">
        <DocumentViewer vendor={vendor} />
        <div className="grid gap-6 md:grid-cols-2">
          <LocationCheck vendor={vendor} />
          <AdminCard title={t('admin.vendorReview.checklist.short')}>
            <VendorChecklist vendorId={vendor.id} checklist={vendor.reviewChecklist} readOnly={vendor.status !== 'PENDING'} />
          </AdminCard>
          <DecisionPanel vendor={vendor} />
        </div>
      </div>
    </AdminPage>
  );
}

function DocumentViewer({ vendor }: { vendor: AdminVendorDetail }) {
  const { t } = useTranslation();
  const [selected, setSelected] = useState<VendorDocumentMeta | null>(null);
  const [masked, setMasked] = useState(true);
  // Each opening issues a 5-minute link and is written to the audit log, so documents load only on request.
  const open = useMutation({ mutationFn: (doc: VendorDocumentMeta) => fetchDocumentLink(vendor.id, doc.id) });

  const show = (doc: VendorDocumentMeta) => {
    setSelected(doc);
    open.mutate(doc);
  };

  return (
    <AdminCard title={t('admin.vendorReview.documents.viewer')} className="min-h-[560px]">
      {vendor.documents.length === 0 ? (
        <EmptyState title={t('admin.vendorReview.documents.none')} hint={t('admin.vendorReview.documents.noneHint')} />
      ) : (
        <div className="space-y-4">
          <div className="flex flex-wrap items-center gap-2 rounded-[10px] bg-ink-100 p-2" role="tablist">
            {vendor.documents.map((doc) => (
              <button
                key={doc.id}
                type="button"
                role="tab"
                aria-selected={selected?.id === doc.id}
                onClick={() => show(doc)}
                className={cn(
                  'rounded-lg px-3 py-1.5 text-xs font-semibold',
                  selected?.id === doc.id ? 'bg-white text-ink-950' : 'text-ink-700 hover:bg-white/60',
                )}
                title={doc.name}
              >
                {t(`admin.vendorReview.documentKind.${doc.kind}`)}
              </button>
            ))}
            <button
              type="button"
              aria-pressed={masked}
              onClick={() => setMasked((m) => !m)}
              className="ml-auto inline-flex items-center gap-1.5 rounded-full bg-copper-100 px-3 py-1.5 text-xs font-semibold text-copper-600"
            >
              {masked ? <EyeOff className="size-3.5" aria-hidden /> : <Eye className="size-3.5" aria-hidden />}
              {t(masked ? 'admin.vendorReview.documents.maskOn' : 'admin.vendorReview.documents.maskOff')}
            </button>
          </div>
          <div className="relative h-[460px] overflow-hidden rounded-[10px] bg-ink-100">
            {!selected ? (
              <p className="flex h-full items-center justify-center p-6 text-center text-sm text-ink-500">
                {t('admin.vendorReview.documents.pick')}
              </p>
            ) : open.isPending ? (
              <p className="flex h-full items-center justify-center text-sm text-ink-500" role="status">
                {t('common.loading')}
              </p>
            ) : open.isError ? (
              <ErrorState error={open.error} onRetry={() => open.mutate(selected)} />
            ) : open.data ? (
              <>
                {open.data.contentType === 'application/pdf' ? (
                  <iframe title={open.data.name} src={open.data.url} className={cn('size-full', masked && 'blur-md')} />
                ) : (
                  <img src={open.data.url} alt={open.data.name} className={cn('size-full object-contain', masked && 'blur-md')} />
                )}
                <p className="absolute bottom-2 left-2 flex items-center gap-2 rounded bg-white/90 px-2 py-1 text-xs text-ink-700">
                  {open.data.name} · {formatDate(selected.createdAt)}
                  {/* Embedded PDF preview depends on the browser's PDF viewer; the same short-lived link always opens. */}
                  <a href={open.data.url} target="_blank" rel="noreferrer" className="font-semibold text-ink-950 underline">
                    {t('admin.vendorReview.documents.openTab')}
                  </a>
                </p>
              </>
            ) : null}
          </div>
          <p className="text-xs text-ink-500">{t('admin.vendorReview.documents.logged')}</p>
        </div>
      )}
    </AdminCard>
  );
}

function LocationCheck({ vendor }: { vendor: AdminVendorDetail }) {
  const { t } = useTranslation();
  const location = vendor.locations[0];
  return (
    <AdminCard title={t('admin.vendorReview.location.title')} className="md:col-span-2">
      {!location ? (
        <p className="text-sm text-ink-500">{t('admin.vendorReview.account.noLocations')}</p>
      ) : (
        <div className="space-y-3">
          <div className="h-[200px] overflow-hidden rounded-[10px] bg-ink-100">
            <LocationMap
              locations={vendor.locations.map((l) => ({ ...l, openingHours: null, appointmentOnly: false }))}
              selectedId={location.id}
            />
          </div>
          <p className="text-[13px] text-ink-700">
            {location.address} · {location.district ? `${location.district}, ` : ''}
            {location.city}
            {location.pinDeviationM !== null && ` · ${t('admin.vendorReview.location.deviation', { m: location.pinDeviationM })}`}
          </p>
          <div className="flex flex-wrap items-center gap-3">
            <StatusChip tone={location.verifiedAt ? 'success' : 'warning'}>
              {t(location.verifiedAt ? 'admin.vendorReview.location.verified' : 'admin.vendorReview.location.unverified')}
            </StatusChip>
            {location.latitude !== null && location.longitude !== null && (
              <a
                className="ml-auto text-sm font-semibold text-ink-950 underline-offset-2 hover:underline"
                href={`https://www.openstreetmap.org/?mlat=${location.latitude}&mlon=${location.longitude}#map=17/${location.latitude}/${location.longitude}`}
                target="_blank"
                rel="noreferrer"
              >
                {t('admin.vendorReview.location.openMap')}
              </a>
            )}
          </div>
        </div>
      )}
    </AdminCard>
  );
}

/** Figma A27 "Karar": a draft reason and note, then "Belge iste" or "Başvuruyu reddet" — both confirmed in a modal. */
function DecisionPanel({ vendor }: { vendor: AdminVendorDetail }) {
  const { t } = useTranslation();
  const [reasonCode, setReasonCode] = useState<ReasonCode | ''>('');
  const [note, setNote] = useState('');
  const [confirm, setConfirm] = useState<'request' | 'reject' | null>(null);
  const request = useRequestDocuments(vendor.id);
  const pending = vendor.status === 'PENDING';
  const draft = { reasonCode: reasonCode || undefined, note };

  return (
    <section className="rounded-[14px] bg-copper-100 p-5" aria-label={t('admin.vendorReview.decision.title')}>
      <h2 className="mb-4 text-[17px] font-semibold text-ink-950">{t('admin.vendorReview.decision.title')}</h2>
      {!pending ? (
        <p className="text-sm text-ink-700">
          {t('admin.vendorReview.decision.decided', { status: t(`admin.vendors.status.${vendor.status}`), date: formatDate(vendor.decidedAt) })}
        </p>
      ) : (
        <div className="space-y-3">
          <label htmlFor="a27-reason" className="block text-xs font-semibold text-ink-700">
            {t('admin.decision.reasonLabel')}
          </label>
          <select
            id="a27-reason"
            value={reasonCode}
            onChange={(e) => setReasonCode(e.target.value as ReasonCode | '')}
            className={adminControl}
          >
            <option value="">{t('admin.decision.reasonPlaceholder')}</option>
            {VENDOR_REASONS.map((code) => (
              <option key={code} value={code}>
                {t(`admin.reasons.${code}`)}
              </option>
            ))}
          </select>
          <textarea
            aria-label={t('admin.vendors.modal.noteLabel')}
            value={note}
            rows={4}
            maxLength={500}
            onChange={(e) => setNote(e.target.value)}
            placeholder={t('admin.vendorReview.decision.notePlaceholder')}
            className={cn(adminControl, 'h-auto py-2.5')}
          />
          {vendor.documentsRequestedAt && (
            <p className="text-xs text-ink-700">
              {t('admin.vendorReview.decision.lastRequest', { date: formatDate(vendor.documentsRequestedAt), note: vendor.documentsRequestNote })}
            </p>
          )}
          {request.isSuccess && (
            <p className="text-xs font-semibold text-[#1a8552]" role="status">
              {t('admin.vendorReview.decision.requested')}
            </p>
          )}
          <div className="flex flex-wrap gap-2.5 pt-2">
            <AdminWrite>
              <Button variant="secondary" className={adminButton.secondary} onClick={() => setConfirm('request')}>
                {t('admin.vendorReview.decision.request')}
              </Button>
            </AdminWrite>
            <AdminWrite>
              <Button variant="primary" className={adminButton.primary} onClick={() => setConfirm('reject')}>
                {t('admin.vendorReview.decision.reject')}
              </Button>
            </AdminWrite>
          </div>
        </div>
      )}

      {confirm === 'request' && (
        <DecisionModal
          title={t('admin.vendorReview.decision.requestTitle', { name: vendor.companyName })}
          description={t('admin.vendorReview.decision.requestBody')}
          confirmLabel={t('admin.vendorReview.decision.request')}
          tone="primary"
          reasons={VENDOR_REASONS}
          optional={false}
          noteLabel={t('admin.vendors.modal.noteLabel')}
          initial={draft}
          pending={request.isPending}
          error={request.error}
          onClose={() => setConfirm(null)}
          onConfirm={(decision) =>
            request.mutate(
              { note: decision.note, reasonCode: decision.reasonCode },
              { onSuccess: () => setConfirm(null) },
            )
          }
        />
      )}
      {confirm === 'reject' && (
        <VendorDecisionModal vendor={vendor} action="reject" initial={draft} onClose={() => setConfirm(null)} />
      )}
    </section>
  );
}
