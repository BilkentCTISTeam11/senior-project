import { Link, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { ArrowUpRight, Mail, Sofa } from 'lucide-react';
import { z } from 'zod';
import { decodeComposeDraft } from '@keyif/scene-schema';
import { useAuthStore } from '../auth/auth.store';
import { cardChip, cardShell, ctaPrimary, ctaSecondary } from './styles';
import type { ChatMessage, InquiryDraft, ModularSuggestion } from './chat.api';

const slug = z
  .string()
  .min(1)
  .max(200)
  .regex(/^[a-zA-Z0-9_-]+$/);
const inquirySchema = z
  .object({
    productId: z.string().uuid(),
    productSlug: slug,
    productName: z.string().min(1).max(160),
    vendorName: z.string().min(1).max(160),
    body: z.string().trim().min(1).max(2000),
  })
  .strict();
const modularSchema = z
  .object({
    systemId: z.string().uuid(),
    systemSlug: slug,
    systemName: z.string().min(1).max(160),
    url: z.string().min(1).max(2400),
    summary: z.string().max(600),
  })
  .strict()
  .refine((value) => {
    const base = `/configure/${encodeURIComponent(value.systemSlug)}`;
    if (value.url === base) return true;
    if (!value.url.startsWith(`${base}?compose=`)) return false;
    const params = new URLSearchParams(value.url.slice(base.length + 1));
    if ([...params.keys()].length !== 1 || !params.has('compose')) return false;
    const decoded = decodeComposeDraft(params.get('compose')!);
    return decoded.ok && decoded.draft.s === value.systemId;
  });
export const parseInquiry = (value: unknown): InquiryDraft | undefined =>
  inquirySchema.safeParse(value).data;
export const parseModular = (value: unknown): ModularSuggestion | undefined =>
  modularSchema.safeParse(value).data;

/** Cards only open the existing review screens; no message, bundle or design is created here. */
export function CommerceCards({ message }: { message: ChatMessage }) {
  const { t } = useTranslation();
  const navigate = useNavigate();
  const userId = useAuthStore((state) => state.principal?.id);
  if (!userId || message.truncated) return null;
  const inquiries = (message.inquiries ?? []).slice(0, 3).flatMap((value) => parseInquiry(value) ?? []);
  const modular = parseModular(message.modular);
  return (
    <div className="mt-3 space-y-3 empty:hidden">
      {inquiries.map((inquiry, index) => (
        <section key={index} aria-label={t('assistant.commerce.inquiry')} className={cardShell}>
          <div className="flex items-start gap-3">
            <span className={`${cardChip} bg-copper-100 text-copper-600`}>
              <Mail aria-hidden className="size-4" />
            </span>
            <div className="min-w-0">
              <p className="font-semibold text-ink-950">{t('assistant.commerce.inquiry')}</p>
              <p className="mt-0.5 text-ink-700">
                {inquiry.productName} · {inquiry.vendorName}
              </p>
            </div>
          </div>
          <p className="my-2 line-clamp-4 whitespace-pre-wrap border-l-2 border-copper-500 pl-3 text-ink-900">
            {inquiry.body}
          </p>
          <p className="mb-3 text-xs text-ink-700">{t('assistant.commerce.reviewInquiry')}</p>
          <button
            type="button"
            className={`${ctaPrimary} w-full sm:w-auto`}
            onClick={() =>
              navigate(`/messages/new?product=${encodeURIComponent(inquiry.productSlug)}`, {
                state: {
                  chatInquiry: { userId, productId: inquiry.productId, body: inquiry.body },
                },
              })
            }
          >
            {t('assistant.commerce.openDraft')}
          </button>
        </section>
      ))}
      {modular && (
        <section aria-label={t('assistant.commerce.modular')} className={cardShell}>
          <div className="flex items-start gap-3">
            <span className={`${cardChip} bg-emerald-100 text-emerald-600`}>
              <Sofa aria-hidden className="size-4" />
            </span>
            <div className="min-w-0">
              <p className="font-semibold text-ink-950">{modular.systemName}</p>
              <p className="mt-0.5 text-ink-700">{modular.summary}</p>
            </div>
          </div>
          <Link className={`${ctaSecondary} mt-3`} to={modular.url}>
            {t('assistant.commerce.openConfigurator')}
            <ArrowUpRight aria-hidden className="size-4" />
          </Link>
        </section>
      )}
    </div>
  );
}
