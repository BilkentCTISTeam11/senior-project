import {
  CAPTURE_COMPLEXITIES, CAPTURE_REFLECTIVE, CAPTURE_SIZE_VERDICTS, capturePhotoSlotKey, capturePhotoSlotsOf, offeredPhotoSlots, captureRouteKey, captureRouteOf, captureScanBlockerKey, captureScanBlockersOf,
} from '@keyif/scene-schema';
import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminCard } from '../../../admin/components/AdminCard';
import { formatDateTime } from '../../../admin/format';
import { type AdminPrecheck, useProductPrechecks } from '../../../admin/prechecks.api';
import { formatSize } from '../../../admin/products.api';
import { CaptureAdviceList } from '../../../components/capture/CaptureAdviceList';
import { useCaptureText } from '../../../components/capture/captureText';

const member = <T extends string>(list: readonly T[], value: unknown): T | null =>
  typeof value === 'string' && (list as readonly string[]).includes(value) ? (value as T) : null;
const ratio = (value: number | null | undefined, lang: string) =>
  typeof value === 'number' && Number.isFinite(value) ? value.toLocaleString(lang.startsWith('en') ? 'en-GB' : 'tr-TR', { minimumFractionDigits: 2, maximumFractionDigits: 2 }) : '—';

/**
 * OC-09 D5 (W8): the product's last pre-checks, newest first, for the reviewing admin. Each shows what the vendor was
 * told (in the vendor's own words, through the shared advice texts) beside what the model read from the photos, so the
 * admin can see where a proposal came from. Read-only: it calls no model and decides nothing.
 *
 * The size verdict is today's: it compares the stored ratio with the size declared now, and the card says so.
 */
export function PrecheckHistoryCard({ productId }: { productId: string }) {
  const { t, i18n } = useTranslation();
  const history = useProductPrechecks(productId);
  let body: ReactNode;
  if (history.isPending) body = <p role="status">{t('common.loading')}</p>;
  else if (history.isError && !history.data) {
    body = (
      <div role="alert" className="space-y-2">
        <p>{t('admin.models.prechecks.loadError')}</p>
        <button type="button" onClick={() => void history.refetch()} className="font-semibold text-ink-900 underline underline-offset-2">
          {t('common.retry')}
        </button>
      </div>
    );
  } else if (history.data.prechecks.length === 0) body = <p>{t('admin.models.prechecks.none')}</p>;
  else {
    const { declared, prechecks, limit } = history.data;
    body = (
      <div className="space-y-4">
        <p>
          {t('admin.models.prechecks.sizeNow', { w: formatSize(declared.width), d: formatSize(declared.depth), h: formatSize(declared.height) })}
        </p>
        <ol className="space-y-4">
          {prechecks.map((precheck, index) => (
            <Row key={precheck.id ?? `${precheck.createdAt}:${index}`} precheck={precheck} lang={i18n.language} />
          ))}
        </ol>
        {prechecks.length >= limit && <p className="text-xs text-ink-500">{t('admin.models.prechecks.limited', { count: limit })}</p>}
      </div>
    );
  }
  return (
    <AdminCard title={t('admin.models.prechecks.title')} subtitle={t('admin.models.prechecks.subtitle')}>
      <div className="text-[13px] text-ink-700">{body}</div>
    </AdminCard>
  );
}

function Fact({ label, children }: { label: string; children: ReactNode }) {
  return (
    <div className="flex flex-wrap gap-x-1.5">
      <dt className="text-ink-500">{label}</dt>
      <dd className="min-w-0 break-words text-ink-950">{children}</dd>
    </div>
  );
}

function Row({ precheck, lang }: { precheck: AdminPrecheck; lang: string }) {
  const { t } = useTranslation();
  const text = useCaptureText();
  const { read, vendor } = precheck;
  const heading = 'mb-1.5 text-xs font-semibold text-ink-950';
  /** A label of the admin's own, or the code as written when this build has none (admins only). */
  const label = (group: 'route' | 'complexity' | 'reflective' | 'size', list: readonly string[], value: unknown) =>
    member(list, value) ? t(`admin.models.prechecks.${group}.${value as string}`) : typeof value === 'string' && value !== '' ? value : '—';
  const slots = (value: unknown) => {
    const list = Array.isArray(value) ? value : [];
    // One entry per photo, in order; a photo the model sorted into no slot keeps its place.
    return list.length === 0 ? '—' : list.map((slot) => { const known = capturePhotoSlotsOf([slot])[0]; return known ? text(capturePhotoSlotKey(known)) ?? known : t('admin.models.prechecks.noSlot'); }).join(', ');
  };
  const source = precheck.source ? t(`admin.models.prechecks.source.${precheck.source}`) : t('admin.models.prechecks.source.unknown');
  const vendorRoute = vendor ? captureRouteOf(vendor.route) : null;
  const routeSentence = vendorRoute ? text(captureRouteKey(vendorRoute)) : null;
  const vendorBlockers = vendor ? captureScanBlockersOf(vendor.blockers) : [];
  const missing = vendor ? vendor.photos.missingFromThese.map((group) => offeredPhotoSlots(capturePhotoSlotsOf(group)).map((slot) => text(capturePhotoSlotKey(slot)) ?? slot).join(' / ')).filter((group) => group !== '') : [];
  return (
    <li className="rounded-[10px] border border-ink-200 p-3.5" data-precheck={precheck.id ?? ''}>
      <p className="font-semibold text-ink-950">
        {formatDateTime(precheck.createdAt, lang)} · {source}
      </p>
      {!read || !vendor ? (
        <p className="mt-2" role="alert">{t('admin.models.prechecks.unreadable')}</p>
      ) : (
        <div className="mt-3 grid gap-4 sm:grid-cols-2">
          <section data-precheck-side="vendor">
            <h3 className={heading}>{t('admin.models.prechecks.told')}</h3>
            <div className="space-y-2">
              {/* The proposal after the blocker rule, as the vendor reads it. */}
              <p>{routeSentence ?? label('route', ['SCAN', 'PHOTO', 'EITHER'], vendor.route)}</p>
              {vendor.scanWarning && (
                <div className="rounded-[9px] bg-[#fcf0cc] p-2.5 text-ink-950">
                  <p className="font-semibold">{t('admin.models.prechecks.scanWarning')}</p>
                  {vendorBlockers.length > 0 && (
                    <ul className="mt-1 list-disc space-y-0.5 pl-5">
                      {vendorBlockers.map((blocker) => (
                        <li key={blocker}>{text(captureScanBlockerKey(blocker)) ?? blocker}</li>
                      ))}
                    </ul>
                  )}
                </div>
              )}
              <CaptureAdviceList advice={vendor.advice} emptyText={t('admin.models.prechecks.noAdvice')} />
              {missing.length > 0 && <p>{t('admin.models.prechecks.missing', { slots: missing.join(', ') })}</p>}
              <dl>
                <Fact label={t('admin.models.prechecks.sizeVerdict')}>{label('size', CAPTURE_SIZE_VERDICTS, vendor.size)}</Fact>
              </dl>
            </div>
          </section>
          <section data-precheck-side="model">
            <h3 className={heading}>{t('admin.models.prechecks.read')}</h3>
            <dl className="space-y-1">
              <Fact label={t('admin.models.prechecks.modelRoute')}>{label('route', ['SCAN', 'PHOTO', 'EITHER'], read.route)}</Fact>
              <Fact label={t('admin.models.prechecks.complexityLabel')}>{label('complexity', CAPTURE_COMPLEXITIES, read.complexity)}</Fact>
              <Fact label={t('admin.models.prechecks.reflectiveLabel')}>{label('reflective', CAPTURE_REFLECTIVE, read.reflective)}</Fact>
              <Fact label={t('admin.models.prechecks.blockers')}>
                {read.blockers.length === 0 ? t('admin.models.prechecks.noneSeen') : read.blockers.map((blocker) => { const known = captureScanBlockersOf([blocker])[0]; return known ? text(captureScanBlockerKey(known)) ?? known : String(blocker); }).join(' ')}
              </Fact>
              <Fact label={t('admin.models.prechecks.conditions')}>
                {read.conditions.length === 0 ? t('admin.models.prechecks.noneSeen') : <CaptureAdviceList advice={read.conditions.map((code) => ({ code, params: {} }))} emptyText={read.conditions.join(', ')} />}
              </Fact>
              <Fact label={t('admin.models.prechecks.photoSlots')}>{slots(read.photoSlots)}</Fact>
              <Fact label={t('admin.models.prechecks.frontal')}>
                {read.frontal === null ? t('admin.models.prechecks.frontalUnknown') : t(read.frontal ? 'admin.models.prechecks.frontalYes' : 'admin.models.prechecks.frontalNo')}
              </Fact>
              <Fact label={t('admin.models.prechecks.ratio')}>
                {precheck.declaredRatios
                  ? t('admin.models.prechecks.ratioAgainst', { read: ratio(read.frontRatio, lang), wh: ratio(precheck.declaredRatios.widthOverHeight, lang), dh: ratio(precheck.declaredRatios.depthOverHeight, lang) })
                  : ratio(read.frontRatio, lang)}
              </Fact>
            </dl>
          </section>
        </div>
      )}
      <p className="mt-3 break-words border-t border-ink-200 pt-2 text-xs text-ink-500">
        {t('admin.models.prechecks.footer', { model: precheck.model || '—', promptVersion: precheck.promptVersion || '—' })}
      </p>
    </li>
  );
}
