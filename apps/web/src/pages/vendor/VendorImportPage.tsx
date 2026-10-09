import { useRef, useState, type DragEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { isApiError } from '../../api/client';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { useVendorAccess } from '../../vendor/access';
import { toErrorText } from '../../lib/errorText';
import {
  type ImportField,
  type ImportMapping,
  type ImportRowReport,
  type ImportUpload,
  type ImportValidation,
  downloadImportTemplate,
  useCommitImport,
  useImportColumns,
  useImportHistory,
  useUploadImport,
  useValidateImport,
} from '../../vendor/stock.api';

const MAX_BYTES = 20 * 1024 * 1024;
type Step = 1 | 2 | 3 | 4;
const STEPS: Step[] = [1, 2, 3, 4];

function Panel({
  title,
  action,
  children,
  className,
}: {
  title: string;
  action?: React.ReactNode;
  children: React.ReactNode;
  className?: string;
}) {
  return (
    <section
      className={cn('space-y-3 rounded-xl border border-ink-200 bg-white p-[18px]', className)}
    >
      <div className="flex min-h-[30px] items-center justify-between gap-3">
        <h2 className="text-[15px] font-semibold text-ink-950">{title}</h2>
        {action}
      </div>
      {children}
    </section>
  );
}

/**
 * V20 Toplu Ürün Aktarımı · CSV [FR-VND-08]: upload → map columns → validate → import.
 * Existing SKUs are updated, new SKUs become drafts; rows with errors are skipped and listed.
 */
export function VendorImportPage() {
  const { t, i18n } = useTranslation();
  const { canWrite } = useVendorAccess();
  const columns = useImportColumns();
  const history = useImportHistory();
  const upload = useUploadImport();
  const validate = useValidateImport();
  const commit = useCommitImport();
  const fileInput = useRef<HTMLInputElement>(null);
  const [step, setStep] = useState<Step>(1);
  const [file, setFile] = useState<ImportUpload | null>(null);
  const [mapping, setMapping] = useState<ImportMapping>({});
  const [validation, setValidation] = useState<ImportValidation | null>(null);
  const [applied, setApplied] = useState<number | null>(null);
  const [fileError, setFileError] = useState<string | null>(null);
  const [dragging, setDragging] = useState(false);

  const required = columns.data?.required ?? [];
  const fields = columns.data?.fields ?? [];
  const missingRequired = required.filter((field) => !mapping[field]);

  const reset = () => {
    setStep(1);
    setFile(null);
    setMapping({});
    setValidation(null);
    setApplied(null);
    setFileError(null);
  };

  const pick = async (picked?: File) => {
    if (!picked) return;
    setFileError(null);
    if (!/\.(csv|txt)$/i.test(picked.name) || picked.size > MAX_BYTES) {
      setFileError(t('vendorImport.errors.file'));
      return;
    }
    try {
      const result = await upload.mutateAsync(picked);
      setFile(result);
      setMapping(result.suggestedMapping);
      setValidation(null);
      setStep(2);
    } catch (error) {
      setFileError(
        isApiError(error)
          ? toErrorText(t, error, 'vendorImport')
          : t('common.error'),
      );
    }
  };

  const runValidation = async () => {
    if (!file) return;
    try {
      setValidation(await validate.mutateAsync({ id: file.id, mapping }));
      setStep(3);
    } catch {
      // shown through validate.error
    }
  };

  const runImport = async () => {
    if (!file) return;
    try {
      const result = await commit.mutateAsync(file.id);
      setApplied(result.applied);
      setStep(4);
    } catch {
      // shown through commit.error
    }
  };

  const onDrop = (event: DragEvent<HTMLDivElement>) => {
    event.preventDefault();
    setDragging(false);
    void pick(event.dataTransfer.files[0]);
  };

  const errorText = (error: unknown) =>
    isApiError(error)
      ? toErrorText(t, error, 'vendorImport')
      : t('common.error');

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full min-w-0 md:w-auto md:flex-1">
          <h1 className="text-[28px] font-bold leading-[41px] tracking-tight text-ink-950">
            {t('vendorImport.title')}
          </h1>
          <p className="text-[13px] text-ink-500">{t('vendorImport.subtitle')}</p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          disabled={!file || step === 4 || missingRequired.length > 0}
          loading={validate.isPending}
          onClick={() => void runValidation()}
        >
          {t('vendorImport.preview')}
        </Button>
        <Button
          size="sm"
          disabled={!canWrite}
          loading={upload.isPending}
          onClick={() => {
            reset();
            fileInput.current?.click();
          }}
        >
          {t('vendorImport.uploadFile')}
        </Button>
        <input
          ref={fileInput}
          type="file"
          accept=".csv,text/csv,text/plain"
          className="sr-only"
          data-testid="import-file"
          aria-label={t('vendorImport.choose')}
          onChange={(event) => {
            const picked = event.target.files?.[0];
            event.target.value = '';
            void pick(picked);
          }}
        />
      </div>

      <ol
        className="flex flex-wrap gap-2 rounded-[10px] border border-ink-200 bg-white p-3.5"
        aria-label={t('vendorImport.title')}
      >
        {STEPS.map((value) => (
          <li
            key={value}
            aria-current={step === value ? 'step' : undefined}
            className={cn(
              'flex h-[38px] min-w-[10rem] flex-1 items-center justify-center rounded-lg px-3 text-xs font-semibold',
              step === value ? 'bg-emerald-100 text-emerald-600' : 'bg-ink-50 text-ink-500',
            )}
          >
            {value} · {t(`vendorImport.steps.${value}`)}
          </li>
        ))}
      </ol>

      <div className="grid items-start gap-4 xl:grid-cols-[minmax(0,1fr)_420px]">
        <div className="min-w-0 space-y-4">
          {step === 1 && (
            <Panel
              title={t('vendorImport.upload.title')}
              action={
                <button
                  type="button"
                  onClick={() => void downloadImportTemplate()}
                  className="text-xs font-semibold text-emerald-600 hover:underline"
                >
                  {t('vendorImport.upload.template')}
                </button>
              }
            >
              <div
                onDragOver={(event) => {
                  event.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={onDrop}
                className={cn(
                  'flex min-h-[250px] flex-col items-center justify-center gap-2 rounded-[10px] border border-dashed bg-ink-50 px-4 text-center',
                  dragging ? 'border-emerald-500' : 'border-ink-200',
                )}
              >
                <p className="text-lg font-semibold text-ink-950">
                  {t('vendorImport.upload.drop')}
                </p>
                <p className="text-xs text-ink-500">{t('vendorImport.upload.limits')}</p>
                <Button
                  size="sm"
                  disabled={!canWrite}
                  loading={upload.isPending}
                  onClick={() => fileInput.current?.click()}
                >
                  {t('vendorImport.upload.choose')}
                </Button>
              </div>
              {fileError && <Alert tone="danger">{fileError}</Alert>}
              <p className="text-xs font-semibold text-ink-500">
                {t('vendorImport.upload.required')}
              </p>
              <div className="flex flex-wrap gap-2">
                {required.map((field) => (
                  <span
                    key={field}
                    className="rounded-full bg-ink-100 px-3 py-1 text-[11px] font-semibold text-ink-700"
                  >
                    {t(`vendorImport.fields.${field}`)}
                  </span>
                ))}
              </div>
              <p className="text-xs text-ink-500">
                {t('vendorImport.upload.newNeeds', {
                  columns: (columns.data?.requiredForNewProducts ?? [])
                    .map((f) => t(`vendorImport.fields.${f}`))
                    .join(', '),
                })}
              </p>
              <div className="border-t border-ink-200 pt-3 text-xs text-ink-700">
                {t('vendorImport.upload.rule')}
              </div>
            </Panel>
          )}

          {step === 2 && file && (
            <Panel
              title={t('vendorImport.map.title', { name: file.filename, count: file.totalRows })}
            >
              <p className="text-xs text-ink-700">{t('vendorImport.map.hint')}</p>
              <div className="grid gap-3 md:grid-cols-2">
                {fields.map((field: ImportField) => (
                  <label key={field} className="block space-y-1 text-xs font-semibold text-ink-700">
                    <span>
                      {t(`vendorImport.fields.${field}`)}
                      {required.includes(field) && <span className="text-danger-600"> *</span>}
                    </span>
                    <select
                      value={mapping[field] ?? ''}
                      onChange={(event) =>
                        setMapping((current) => ({
                          ...current,
                          [field]: event.target.value || undefined,
                        }))
                      }
                      className="h-10 w-full rounded-lg border border-ink-200 bg-white px-2 text-sm font-normal text-ink-950"
                    >
                      <option value="">{t('vendorImport.map.none')}</option>
                      {file.headers.map((header) => (
                        <option key={header} value={header}>
                          {header}
                        </option>
                      ))}
                    </select>
                  </label>
                ))}
              </div>
              {missingRequired.length > 0 && (
                <Alert tone="warning">
                  {t('vendorImport.map.missing', {
                    columns: missingRequired.map((f) => t(`vendorImport.fields.${f}`)).join(', '),
                  })}
                </Alert>
              )}
              {validate.isError && <Alert tone="danger">{errorText(validate.error)}</Alert>}
              <div className="overflow-x-auto">
                <table className="w-full min-w-[520px] text-left text-xs">
                  <thead className="bg-ink-50 text-[11px] font-semibold text-ink-500">
                    <tr>
                      {file.headers.map((header) => (
                        <th key={header} className="px-2 py-1.5">
                          {header}
                        </th>
                      ))}
                    </tr>
                  </thead>
                  <tbody>
                    {file.sample.map((cells, row) => (
                      <tr key={row} className="border-b border-ink-200">
                        {file.headers.map((header, col) => (
                          <td key={header} className="px-2 py-1.5 text-ink-700">
                            {cells[col] ?? ''}
                          </td>
                        ))}
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
              <div className="flex justify-between gap-2">
                <Button variant="secondary" size="sm" onClick={reset}>
                  {t('vendorImport.startOver')}
                </Button>
                <Button
                  size="sm"
                  disabled={missingRequired.length > 0}
                  loading={validate.isPending}
                  onClick={() => void runValidation()}
                >
                  {t('vendorImport.map.next')}
                </Button>
              </div>
            </Panel>
          )}

          {step === 3 && validation && (
            <Panel title={t('vendorImport.validate.title')}>
              <div className="grid grid-cols-2 gap-3 md:grid-cols-4">
                <Count label={t('vendorImport.validate.creates')} value={validation.creates} />
                <Count label={t('vendorImport.validate.updates')} value={validation.updates} />
                <Count
                  label={t('vendorImport.validate.warnings')}
                  value={validation.counts.warning}
                  tone="warning"
                />
                <Count
                  label={t('vendorImport.validate.errors')}
                  value={validation.counts.error}
                  tone="danger"
                />
              </div>
              {validation.counts.error > 0 && (
                <Alert tone="warning">
                  {t('vendorImport.validate.skipped', { count: validation.counts.error })}
                </Alert>
              )}
              {validation.problems.length > 0 && (
                <ul
                  className="divide-y divide-ink-200 rounded-lg border border-ink-200 text-xs"
                  data-testid="import-problems"
                >
                  {validation.problems.map((row) => (
                    <ProblemRow key={row.line} row={row} />
                  ))}
                </ul>
              )}
              {commit.isError && <Alert tone="danger">{errorText(commit.error)}</Alert>}
              <div className="flex justify-between gap-2">
                <Button variant="secondary" size="sm" onClick={() => setStep(2)}>
                  {t('vendorImport.validate.back')}
                </Button>
                <Button
                  size="sm"
                  disabled={!canWrite || validation.counts.ok + validation.counts.warning === 0}
                  loading={commit.isPending}
                  onClick={() => void runImport()}
                >
                  {t('vendorImport.validate.import', {
                    count: validation.counts.ok + validation.counts.warning,
                  })}
                </Button>
              </div>
            </Panel>
          )}

          {step === 4 && (
            <Panel title={t('vendorImport.done.title')}>
              <Alert tone="success">{t('vendorImport.done.body', { count: applied ?? 0 })}</Alert>
              <div className="flex flex-wrap gap-2">
                <Link
                  to="/vendor/products"
                  className="inline-flex h-9 items-center rounded-xl bg-emerald-500 px-4 text-sm font-semibold text-white hover:bg-emerald-600"
                >
                  {t('vendorImport.done.products')}
                </Link>
                <Link
                  to="/vendor/stock"
                  className="inline-flex h-9 items-center rounded-xl border border-ink-200 bg-white px-4 text-sm font-semibold hover:bg-ink-100"
                >
                  {t('vendorImport.done.stock')}
                </Link>
                <Button variant="secondary" size="sm" onClick={reset}>
                  {t('vendorImport.done.again')}
                </Button>
              </div>
            </Panel>
          )}
        </div>

        <aside className="space-y-4">
          <Panel title={t('vendorImport.guide.title')}>
            {(
              [
                ['format', 'CSV'],
                ['charset', 'UTF-8'],
                ['rows', (5000).toLocaleString(i18n.language)],
                ['images', 'HTTPS'],
              ] as const
            ).map(([key, value]) => (
              <div
                key={key}
                className="flex items-center justify-between border-b border-ink-100 py-2 text-xs last:border-b-0"
              >
                <span className="text-ink-500">{t(`vendorImport.guide.${key}`)}</span>
                <span className="font-semibold text-ink-950">{value}</span>
              </div>
            ))}
          </Panel>
          <Panel title={t('vendorImport.recent.title')}>
            {history.isPending && <p className="text-xs text-ink-500">{t('common.loading')}</p>}
            {history.data?.length === 0 && (
              <p className="text-xs text-ink-500">{t('vendorImport.recent.empty')}</p>
            )}
            <ul className="space-y-3">
              {history.data?.slice(0, 5).map((item) => (
                <li
                  key={item.id}
                  className="space-y-0.5 border-b border-ink-100 pb-3 last:border-b-0 last:pb-0"
                >
                  <p className="truncate text-[13px] font-semibold text-ink-950">{item.filename}</p>
                  <p className="text-[11px] text-ink-500">
                    {t('vendorImport.recent.rows', {
                      total: item.totalRows,
                      ok: item.okRows + item.warningRows,
                      warnings: item.warningRows,
                    })}
                  </p>
                  <span className="inline-flex h-[22px] items-center rounded-full bg-ink-100 px-2.5 text-[11px] font-semibold text-ink-700">
                    {t(`vendorImport.status.${item.status}`)}
                  </span>
                </li>
              ))}
            </ul>
          </Panel>
        </aside>
      </div>
    </section>
  );
}

function Count({
  label,
  value,
  tone,
}: {
  label: string;
  value: number;
  tone?: 'warning' | 'danger';
}) {
  return (
    <div className="rounded-lg border border-ink-200 p-3">
      <p className="text-[11px] text-ink-500">{label}</p>
      <p
        className={cn(
          'text-xl font-bold',
          tone === 'danger' && value > 0 && 'text-danger-600',
          tone === 'warning' && value > 0 && 'text-warning-600',
        )}
      >
        {value}
      </p>
    </div>
  );
}

function ProblemRow({ row }: { row: ImportRowReport }) {
  const { t } = useTranslation();
  return (
    <li className="flex flex-wrap items-start gap-x-3 gap-y-1 px-3 py-2">
      <span className="w-14 shrink-0 font-semibold text-ink-500">
        {t('vendorImport.validate.line', { line: row.line })}
      </span>
      <span className="min-w-0 flex-1">
        <span className="font-semibold text-ink-950">{row.sku ?? row.name ?? '—'}</span>
        {row.issues.map((issue, index) => (
          <span
            key={index}
            className={cn(
              'block',
              issue.code.startsWith('E_') ? 'text-danger-600' : 'text-warning-600',
            )}
          >
            {t(`vendorImport.issues.${issue.code}`, { defaultValue: issue.code })}
            {issue.field ? ` (${t(`vendorImport.fields.${issue.field}`)})` : ''}
          </span>
        ))}
      </span>
    </li>
  );
}
