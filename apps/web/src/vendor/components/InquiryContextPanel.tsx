import { type ReactNode } from 'react';
import { VerifiedProfessionalBadge } from '../../professional/VerifiedProfessionalBadge';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { formatPrice } from '../../catalog/catalog.api';
import { type InquiryContext, requestNumber } from '../inbox.api';

function Card({
  title,
  action,
  children,
}: {
  title: string;
  action?: ReactNode;
  children: ReactNode;
}) {
  return (
    <section className="rounded-xl border border-ink-200 bg-white px-[18px] py-4">
      <div className="mb-2 flex min-h-7 items-center justify-between gap-3">
        <h3 className="text-sm font-semibold text-ink-950">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  );
}

export function InfoRow({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div className="flex min-h-[34px] items-center justify-between gap-4 text-xs">
      <span className="text-ink-500">{label}</span>
      <span className="text-right font-semibold text-ink-950">{value}</span>
    </div>
  );
}

const link = 'text-xs font-semibold text-emerald-600 hover:underline';

/**
 * Right-hand column of the inbox workspace (V08/V09/V24): who is asking, the product they asked about, and
 * the attached design with the live facts (variant, price difference, lead time) of this vendor's pieces.
 */
export function InquiryContextPanel({ context }: { context: InquiryContext }) {
  const { t, i18n } = useTranslation();
  const { customer, product, design } = context;
  const stock =
    product === null
      ? null
      : product.variants.length > 0
        ? product.variants.map((v) => `${v.name}: ${v.stock ?? '—'}`).join(' · ')
        : product.stock === null
          ? '—'
          : String(product.stock);
  const lead = product
    ? (product.variants.length > 0
        ? Math.max(0, ...product.variants.map((v) => v.leadTimeDays ?? 0))
        : (product.leadTimeDays ?? 0)) || null
    : null;

  return (
    <div className="space-y-3">
      <Card title={t('vendorInbox.context.customer')}>
        <InfoRow
          label={t('vendorInbox.context.name')}
          value={
            <span className="inline-flex flex-wrap items-center justify-end gap-1.5">
              {customer.name}
              {customer.verifiedProfessional && <VerifiedProfessionalBadge />}
            </span>
          }
        />
        <InfoRow
          label={t('vendorInbox.context.inquiryNo')}
          value={`#${requestNumber(context.thread.number)}`}
        />
        <InfoRow
          label={t('vendorInbox.context.totalInquiries')}
          value={t('vendorInbox.context.inquiries', { count: customer.inquiryCount })}
        />
        <p className="mt-1 text-[11px] text-ink-500">
          {t(context.thread.sampleRequest ? 'vendorInbox.context.samplePrivacy' : 'vendorInbox.context.privacy')}
        </p>
      </Card>

      {product && (
        <Card
          title={t('vendorInbox.context.product')}
          action={
            <Link to={`/vendor/products/${product.id}`} className={link}>
              {t('vendorInbox.context.openProduct')}
            </Link>
          }
        >
          <div className="flex items-center gap-3 pb-2">
            <div className="size-16 shrink-0 overflow-hidden rounded-lg bg-emerald-100">
              {product.thumbnailUrl && (
                <img src={product.thumbnailUrl} alt="" className="size-full object-cover" />
              )}
            </div>
            <div className="min-w-0">
              <p className="truncate text-sm font-semibold text-ink-950">{product.name}</p>
              {product.sku && <p className="text-[11px] text-ink-500">SKU: {product.sku}</p>}
              <p className="text-[13px] font-semibold text-emerald-600">
                {formatPrice(product.price, product.currency)}
              </p>
            </div>
          </div>
          <div className="border-t border-ink-200 pt-1">
            <InfoRow label={t('vendorInbox.context.stock')} value={stock} />
            <InfoRow
              label={t('vendorInbox.context.lead')}
              value={lead ? t('vendorInbox.context.days', { count: lead }) : '—'}
            />
            <InfoRow
              label={t('vendorInbox.context.status')}
              value={t(
                `vendorProducts.status.${product.status === 'DELETED' ? 'INACTIVE' : product.status}`,
              )}
            />
          </div>
        </Card>
      )}

      {design && (
        <Card title={t('vendorInbox.context.design')}>
          <div className="flex min-h-[90px] items-center justify-center rounded-xl bg-ink-100 px-4 text-center text-sm font-semibold text-ink-500">
            {design.name} · {design.roomName}
          </div>
          <div className="mt-3 flex flex-wrap gap-2">
            <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-600">
              {t('vendorInbox.context.items', { count: design.itemCount })}
            </span>
            <span className="rounded-full bg-emerald-100 px-3 py-1 text-xs font-semibold text-emerald-600">
              {t('vendorInbox.context.cost', { total: formatPrice(design.total, design.currency) })}
            </span>
          </div>
          <p className="mt-2 text-[11px] text-ink-500">
            {t('vendorInbox.context.captured', {
              date: new Date(design.capturedAt).toLocaleDateString(i18n.language),
            })}
          </p>
          {design.lines.length > 0 && (
            <ul className="mt-2 divide-y divide-ink-200">
              {design.lines.map((line, index) => (
                <li key={`${line.productId}-${index}`} className="space-y-0.5 py-2.5 text-[13px]">
                  <p className="font-semibold text-ink-950">{line.name}</p>
                  <p className="text-ink-700">
                    {[
                      line.variantName &&
                        t('vendorInbox.context.variant', { name: line.variantName }),
                      line.priceDelta
                        ? t('vendorInbox.context.priceDelta', {
                            amount: `${line.priceDelta > 0 ? '+' : ''}${formatPrice(line.priceDelta, design.currency)}`,
                          })
                        : null,
                      line.leadTimeDays
                        ? t('vendorInbox.context.availability', { count: line.leadTimeDays })
                        : null,
                      line.sku && `SKU ${line.sku}`,
                    ]
                      .filter(Boolean)
                      .join(' · ') || formatPrice(line.unitPrice, design.currency)}
                  </p>
                </li>
              ))}
            </ul>
          )}
        </Card>
      )}
    </div>
  );
}
