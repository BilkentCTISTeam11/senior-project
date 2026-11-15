import { X } from 'lucide-react';
import { useEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { isApiError } from '../../api/client';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import {
  MODEL_PHOTOS_MAX,
  MODEL_PHOTOS_MIN,
  type ModelRequest,
  type ModelRequestStatus,
  useCreateModelRequest,
  useModelRequests,
} from '../../vendor/model.api';
import { useVendorProducts, useVendorAssets } from '../../vendor/products.api';
import { toErrorText } from '../../lib/errorText';
import { PhotoModelLink } from './photoModel/PhotoModelLink';

const IMAGE_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_PHOTO_BYTES = 8 * 1024 * 1024;

const requestTone: Record<ModelRequestStatus, string> = {
  SUBMITTED: 'bg-copper-100 text-copper-600',
  IN_PROGRESS: 'bg-copper-100 text-copper-600',
  DELIVERED: 'bg-emerald-100 text-emerald-600',
  REJECTED: 'bg-danger-600/10 text-danger-600',
};

const GUIDE = [
  ['front', 'frontHint'],
  ['side', 'sideHint'],
  ['detail', 'detailHint'],
  ['scale', 'scaleHint'],
] as const;

/**
 * V31 3D Destek ve AR [FR-AST-04/05/09]: request a Tier 1 model from reference photos, read the scanning
 * guide and see which device formats (GLB, USDZ, web AR, iOS AR) the product's current model supports.
 */
export function Vendor3dSupportPage() {
  const { t, i18n } = useTranslation();
  const products = useVendorProducts({ page: 1, pageSize: 100 });
  const requests = useModelRequests();
  const create = useCreateModelRequest();
  const fileInput = useRef<HTMLInputElement>(null);
  const [productId, setProductId] = useState('');
  const [photos, setPhotos] = useState<File[]>([]);
  const [note, setNote] = useState('');
  const [photoError, setPhotoError] = useState<string | null>(null);
  const [sent, setSent] = useState(false);
  const assets = useVendorAssets(productId || undefined);
  const previews = useMemo(() => photos.map((file) => URL.createObjectURL(file)), [photos]);
  useEffect(() => () => previews.forEach((url) => URL.revokeObjectURL(url)), [previews]);

  const list = products.data?.items ?? [];
  const product = list.find((item) => item.id === productId);
  const productRequests =
    requests.data?.items.filter((request) => request.product.id === productId) ?? [];
  const openRequest = productRequests.find(
    (r) => r.status === 'SUBMITTED' || r.status === 'IN_PROGRESS',
  );
  const quota = requests.data?.quota;
  const noQuota = quota?.remaining === 0;

  const current = assets.data?.assets.find(
    (asset) => asset.isCurrent && asset.status === 'VALIDATED',
  );
  const inReview = assets.data?.assets.find((asset) => asset.status === 'ADMIN_REVIEW');
  const device = useMemo(
    () => [
      { key: 'glb', state: current ? 'ready' : inReview ? 'review' : 'none' },
      { key: 'usdz', state: current?.usdzUrl ? 'ready' : 'none' },
      { key: 'webAr', state: current ? 'ready' : 'waiting' },
      { key: 'iosAr', state: current?.usdzUrl ? 'ready' : 'waiting' },
    ],
    [current, inReview],
  );

  const addPhotos = (files: File[]) => {
    setPhotoError(null);
    const valid = files.filter(
      (file) => IMAGE_TYPES.includes(file.type) && file.size <= MAX_PHOTO_BYTES,
    );
    if (valid.length < files.length) setPhotoError(t('vendor3d.errors.photoType'));
    // At most MODEL_PHOTOS_MAX; say so when some of the chosen photos did not fit.
    else if (photos.length + valid.length > MODEL_PHOTOS_MAX) setPhotoError(t('vendor3d.errors.photoLimit', { max: MODEL_PHOTOS_MAX }));
    setPhotos((current) => [...current, ...valid].slice(0, MODEL_PHOTOS_MAX));
  };

  const steps = [
    { key: 'product', done: Boolean(productId) },
    { key: 'photos', done: photos.length >= MODEL_PHOTOS_MIN || productRequests.length > 0 },
    { key: 'measures', done: Boolean(product) },
    { key: 'send', done: sent || productRequests.length > 0 },
    { key: 'ar', done: Boolean(current) },
  ];
  const firstOpen = steps.findIndex((step) => !step.done);

  const submit = async () => {
    if (!productId) return;
    try {
      await create.mutateAsync({ productId, note, photos });
      setPhotos([]);
      setNote('');
      setSent(true);
    } catch {
      // create.error is shown below
    }
  };

  const canSend =
    Boolean(productId) && photos.length >= MODEL_PHOTOS_MIN && !openRequest && !noQuota;

  return (
    <section className="space-y-4">
      <div className="flex flex-wrap items-end gap-3">
        <div className="w-full min-w-0 md:w-auto md:flex-1">
          <h1 className="text-[30px] font-bold leading-tight tracking-tight text-ink-950">
            {t('vendor3d.title')}
          </h1>
          <p className="text-sm text-ink-500">{t('vendor3d.subtitle')}</p>
        </div>
        <Button
          size="sm"
          disabled={!canSend}
          loading={create.isPending}
          onClick={() => void submit()}
        >
          {t('vendor3d.request')}
        </Button>
      </div>

      {sent && <Alert tone="success">{t('vendor3d.sent')}</Alert>}
      {create.isError && (
        <Alert tone="danger">
          {isApiError(create.error)
            ? toErrorText(t, create.error, 'vendor3d')
            : t('common.error')}
        </Alert>
      )}
      {products.isError && <Alert tone="danger">{t('common.error')}</Alert>}

      <div className="grid items-start gap-4 xl:grid-cols-[300px_minmax(0,1fr)_420px]">
        <section className="rounded-[14px] border border-ink-200 bg-white p-5">
          <h2 className="mb-3 text-lg font-semibold text-ink-950">{t('vendor3d.steps.title')}</h2>
          <ol className="space-y-3">
            {steps.map((step, index) => (
              <li
                key={step.key}
                aria-current={index === firstOpen ? 'step' : undefined}
                className={cn(
                  'rounded-[10px] px-4 py-3 text-[13px]',
                  step.done
                    ? 'bg-emerald-100 text-emerald-600'
                    : index === firstOpen
                      ? 'border border-emerald-500 bg-white'
                      : 'bg-ink-50 text-ink-700',
                )}
              >
                <p className="font-semibold">
                  {index + 1} · {t(`vendor3d.steps.${step.key}`)}
                </p>
                <p className="mt-0.5 text-xs font-normal opacity-80">
                  {step.done ? t('vendor3d.steps.done') : t(`vendor3d.steps.${step.key}Hint`)}
                </p>
              </li>
            ))}
          </ol>
        </section>

        <section className="space-y-4 rounded-[14px] border border-ink-200 bg-white p-5">
          <h2 className="text-lg font-semibold text-ink-950">{t('vendor3d.guide.title')}</h2>
          <div className="grid gap-3 sm:grid-cols-2">
            {GUIDE.map(([title, hint]) => (
              <div
                key={title}
                className="flex min-h-[120px] flex-col justify-between rounded-xl bg-ink-100 p-4"
              >
                <p className="text-sm font-semibold text-ink-950">{t(`vendor3d.guide.${title}`)}</p>
                <span className="w-fit rounded-full bg-white px-3 py-1 text-xs font-semibold text-emerald-600">
                  {t(`vendor3d.guide.${hint}`)}
                </span>
              </div>
            ))}
          </div>
          <div className="rounded-xl border border-ink-200 p-4 text-[13px] text-ink-700">
            <p className="mb-2 font-semibold text-ink-950">{t('vendor3d.guide.tipsTitle')}</p>
            <ul className="divide-y divide-ink-200">
              {(['tip1', 'tip2', 'tip3'] as const).map((tip) => (
                <li key={tip} className="py-2 first:pt-0 last:pb-0">
                  {t(`vendor3d.guide.${tip}`)}
                </li>
              ))}
            </ul>
          </div>

          <div className="space-y-3 border-t border-ink-200 pt-4">
            <h3 className="text-sm font-semibold text-ink-950">{t('vendor3d.form.title')}</h3>
            <label className="block space-y-1 text-sm font-medium text-ink-700">
              <span>{t('vendor3d.form.product')}</span>
              <select
                value={productId}
                onChange={(event) => {
                  setProductId(event.target.value);
                  setSent(false);
                }}
                className="h-11 w-full rounded-xl border border-ink-200 bg-white px-3 text-sm font-normal text-ink-950"
              >
                <option value="">{t('vendor3d.form.choose')}</option>
                {list.map((item) => (
                  <option key={item.id} value={item.id}>
                    {item.name}
                  </option>
                ))}
              </select>
            </label>
            {product && (
              <p className="text-xs text-ink-500">
                {t('vendor3d.form.measures')}{' '}
                <Link
                  to={`/vendor/products/${product.id}`}
                  className="font-semibold text-emerald-600 hover:underline"
                >
                  {t('vendor3d.form.editMeasures')}
                </Link>
              </p>
            )}
            {/* OC-10a part 11: building the model from the vendor's own photos, only where the server opens it for this vendor. */}
            {product && <PhotoModelLink key={product.id} productId={product.id} />}
            <div>
              <p className="mb-1 text-sm font-medium text-ink-700">
                {t('vendor3d.form.photos', {
                  min: MODEL_PHOTOS_MIN,
                  max: MODEL_PHOTOS_MAX,
                  count: photos.length,
                })}
              </p>
              <div className="flex flex-wrap gap-2">
                {photos.map((file, index) => (
                  <div key={`${file.name}-${index}`} className="relative">
                    <img
                      src={previews[index]}
                      alt={file.name}
                      className="size-16 rounded-lg object-cover"
                    />
                    <button
                      type="button"
                      aria-label={t('vendorProducts.actions.deletePhoto')}
                      onClick={() => setPhotos((current) => current.filter((_, i) => i !== index))}
                      className="absolute -right-1.5 -top-1.5 flex size-5 items-center justify-center rounded-full bg-ink-950 text-white"
                    >
                      <X className="size-3" aria-hidden />
                    </button>
                  </div>
                ))}
                {photos.length < MODEL_PHOTOS_MAX && (
                  <button
                    type="button"
                    onClick={() => fileInput.current?.click()}
                    className="flex size-16 items-center justify-center rounded-lg border border-dashed border-ink-300 text-xs font-semibold text-ink-500 hover:bg-ink-50"
                  >
                    + {t('vendor3d.form.add')}
                  </button>
                )}
              </div>
              <input
                ref={fileInput}
                type="file"
                multiple
                accept="image/jpeg,image/png,image/webp"
                className="sr-only"
                data-testid="model-photos"
                aria-label={t('vendor3d.form.add')}
                onChange={(event) => {
                  addPhotos(Array.from(event.target.files ?? []));
                  event.target.value = '';
                }}
              />
              {photoError && <p className="mt-1 text-xs text-danger-600">{photoError}</p>}
            </div>
            <label className="block space-y-1 text-sm font-medium text-ink-700">
              <span>{t('vendor3d.form.note')}</span>
              <textarea
                value={note}
                maxLength={1000}
                rows={3}
                onChange={(event) => setNote(event.target.value)}
                className="w-full rounded-xl border border-ink-200 bg-white px-3 py-2 text-sm font-normal text-ink-950"
              />
            </label>
            {openRequest && (
              <p className="text-xs text-warning-600">{t('vendor3d.errors.REQUEST_OPEN')}</p>
            )}
            {noQuota && (
              <p className="text-xs text-warning-600">{t('vendor3d.errors.QUOTA_EXCEEDED')}</p>
            )}
          </div>
        </section>

        <section className="space-y-4 rounded-[14px] border border-ink-200 bg-white p-5">
          <h2 className="text-lg font-semibold text-ink-950">{t('vendor3d.status.title')}</h2>
          {quota && (
            <span className="inline-flex h-[30px] items-center rounded-full bg-emerald-100 px-3.5 text-xs font-semibold text-emerald-600">
              {quota.limit === null
                ? t('vendor3d.quota.unlimited')
                : t('vendor3d.quota.left', { remaining: quota.remaining ?? 0, limit: quota.limit })}
            </span>
          )}
          <ul className="divide-y divide-ink-200 text-[13px]">
            {device.map((row) => (
              <li key={row.key} className="flex items-center justify-between py-3">
                <span className="font-semibold text-ink-950">
                  {t(`vendor3d.status.${row.key}`)}
                </span>
                <span
                  className={
                    row.state === 'ready' ? 'font-semibold text-emerald-600' : 'text-ink-500'
                  }
                >
                  {productId ? t(`vendor3d.state.${row.state}`) : '—'}
                </span>
              </li>
            ))}
          </ul>
          {productId && product && (
            <p className="text-xs text-ink-500">
              {t('vendor3d.status.selected')}:{' '}
              <span className="font-semibold text-ink-950">{product.name}</span>{' '}
              <Link
                to={`/vendor/products/${product.id}/model`}
                className="font-semibold text-emerald-600 hover:underline"
              >
                {t('vendor3d.status.lifecycle')}
              </Link>
            </p>
          )}

          <div className="border-t border-ink-200 pt-4">
            <h3 className="mb-2 text-sm font-semibold text-ink-950">
              {t('vendor3d.requests.title')}
            </h3>
            {requests.data?.items.length === 0 && (
              <p className="text-xs text-ink-500">{t('vendor3d.requests.empty')}</p>
            )}
            <ul className="space-y-3">
              {requests.data?.items.map((request) => (
                <RequestRow key={request.id} request={request} locale={i18n.language} />
              ))}
            </ul>
          </div>
        </section>
      </div>
    </section>
  );
}

function RequestRow({ request, locale }: { request: ModelRequest; locale: string }) {
  const { t } = useTranslation();
  return (
    <li className="space-y-1 text-xs">
      <div className="flex items-center justify-between gap-2">
        <span className="truncate text-[13px] font-semibold text-ink-950">
          {request.product.name}
        </span>
        <span
          className={cn(
            'inline-flex h-[22px] shrink-0 items-center rounded-full px-2.5 text-[11px] font-semibold',
            requestTone[request.status],
          )}
        >
          {t(`vendor3d.requests.status.${request.status}`)}
        </span>
      </div>
      <p className="text-ink-500">
        {new Date(request.createdAt).toLocaleDateString(locale, { day: 'numeric', month: 'short' })}{' '}
        · {t('vendor3d.requests.photos', { count: request.photos.length })}
      </p>
      {request.adminNote && <p className="text-ink-700">{request.adminNote}</p>}
    </li>
  );
}
