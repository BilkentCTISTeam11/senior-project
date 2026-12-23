import { FileText } from 'lucide-react';
import { useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isApiError } from '../../api/client';
import { Button } from '../../components/ui/Button';
import { NoticeBanner } from '../../components/ui/NoticeBanner';
import { openLater } from '../../lib/openLater';
import {
  DOCUMENT_KINDS,
  fetchVendorDocumentLink,
  useRemoveVendorDocument,
  useUploadVendorDocument,
  useVendorDocuments,
  type VendorDocumentKind,
} from '../documents.api';

const kb = (bytes: number) => `${Math.max(1, Math.round(bytes / 1024))} KB`;

/**
 * V02 "Başvuru belgeleri" (FR-ADM-01 / admin A27): while the application is pending the owner uploads the
 * documents the team verifies. Files are private; a name opens a short-lived link.
 */
export function VendorDocumentsCard() {
  const { t } = useTranslation();
  const docs = useVendorDocuments();
  const upload = useUploadVendorDocument();
  const remove = useRemoveVendorDocument();
  const [kind, setKind] = useState<VendorDocumentKind>('TAX_CERTIFICATE');
  const picker = useRef<HTMLInputElement>(null);

  if (docs.isPending) return null;
  if (docs.isError) {
    return <NoticeBanner tone="danger">{t('vendorDocuments.loadError')}</NoticeBanner>;
  }
  const data = docs.data;
  const full = data.documents.length >= data.maxDocuments;
  const uploadError = upload.error
    ? isApiError(upload.error) && ['FILE_TYPE', 'DOCUMENTS_LIMIT', 'VENDOR_NOT_PENDING'].includes(upload.error.code)
      ? t(`vendorDocuments.errors.${upload.error.code}`)
      : isApiError(upload.error) && upload.error.statusCode === 413
        ? t('vendorDocuments.errors.FILE_TOO_LARGE')
        : t('vendorDocuments.errors.generic')
    : null;

  return (
    <section
      className="space-y-4 rounded-[var(--radius-card)] border border-ink-200 bg-white p-5"
      aria-labelledby="vendor-documents"
    >
      <div>
        <h2 id="vendor-documents" className="text-lg font-semibold text-ink-950">
          {t('vendorDocuments.title')}
        </h2>
        <p className="text-sm text-ink-700">{t(data.editable ? 'vendorDocuments.hint' : 'vendorDocuments.frozen')}</p>
      </div>

      {data.request && data.editable && (
        <NoticeBanner tone="warning">
          {t('vendorDocuments.requested')}
          {data.request.note && <span className="mt-0.5 block font-normal">{data.request.note}</span>}
        </NoticeBanner>
      )}

      {data.editable && (
        <div className="flex flex-wrap items-end gap-3">
          <div className="space-y-1.5">
            <label htmlFor="vendor-document-kind" className="block text-sm font-medium text-ink-700">
              {t('vendorDocuments.kindLabel')}
            </label>
            <select
              id="vendor-document-kind"
              value={kind}
              onChange={(e) => setKind(e.target.value as VendorDocumentKind)}
              className="h-10 rounded-xl border border-ink-200 bg-white px-3 text-sm focus:outline-none focus:ring-2 focus:ring-emerald-500/40"
            >
              {DOCUMENT_KINDS.map((k) => (
                <option key={k} value={k}>
                  {t(`vendorDocuments.kinds.${k}`)}
                </option>
              ))}
            </select>
          </div>
          <Button size="sm" variant="secondary" loading={upload.isPending} disabled={full} onClick={() => picker.current?.click()}>
            {t('vendorDocuments.choose')}
          </Button>
          <input
            ref={picker}
            type="file"
            hidden
            accept="application/pdf,image/jpeg,image/png"
            onChange={(event) => {
              const file = event.target.files?.[0];
              if (file) upload.mutate({ file, kind });
              event.target.value = '';
            }}
          />
          <p className="text-xs text-ink-500">{t('vendorDocuments.limits', { max: data.maxDocuments })}</p>
        </div>
      )}
      {uploadError && <p className="text-xs text-danger-600">{uploadError}</p>}
      {remove.isError && (
        <p className="text-xs text-danger-600" role="alert">
          {t('vendorDocuments.errors.remove')}
        </p>
      )}

      {data.documents.length === 0 ? (
        <p className="text-sm text-ink-500">{t('vendorDocuments.empty')}</p>
      ) : (
        <ul className="space-y-1.5">
          {data.documents.map((doc) => (
            <li key={doc.id} className="flex items-center gap-3 rounded-lg border border-ink-200 px-3 py-2 text-sm">
              <FileText className="size-4 shrink-0 text-ink-500" aria-hidden />
              <span className="shrink-0 text-xs font-semibold text-ink-700">{t(`vendorDocuments.kinds.${doc.kind}`)}</span>
              <button
                type="button"
                onClick={() => openLater(fetchVendorDocumentLink(doc.id))}
                className="min-w-0 flex-1 truncate text-left font-medium text-emerald-600 hover:underline"
              >
                {doc.name}
              </button>
              <span className="flex shrink-0 items-center gap-3 text-xs text-ink-500">
                {kb(doc.size)}
                {data.editable && (
                  <button
                    type="button"
                    className="font-semibold text-danger-600 hover:underline"
                    onClick={() => remove.mutate(doc.id)}
                    aria-label={t('vendorDocuments.removeDoc', { name: doc.name })}
                  >
                    {t('vendorDocuments.remove')}
                  </button>
                )}
              </span>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
