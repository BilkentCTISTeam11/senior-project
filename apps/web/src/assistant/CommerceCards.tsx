import { Link, useNavigate } from 'react-router';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import { decodeComposeDraft } from '@keyif/scene-schema';
import { useAuthStore } from '../auth/auth.store';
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
    <div className="space-y-3">
      {inquiries.map((inquiry, index) => (
        <section
          key={index}
          aria-label={t('assistant.commerce.inquiry')}
          className="mt-3 rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm"
        >
          <p className="font-semibold">{t('assistant.commerce.inquiry')}</p>
          <p className="mt-1 text-ink-700">
            {inquiry.productName} · {inquiry.vendorName}
          </p>
          <p className="my-2 whitespace-pre-wrap text-ink-800">{inquiry.body}</p>
          <p className="mb-3 text-xs text-ink-600">{t('assistant.commerce.reviewInquiry')}</p>
          <button
            type="button"
            className="rounded-lg bg-emerald-700 px-3 py-2 font-semibold text-white hover:bg-emerald-800"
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
        <section
          aria-label={t('assistant.commerce.modular')}
          className="mt-3 rounded-xl border border-ink-200 p-3 text-sm"
        >
          <p className="font-semibold">{modular.systemName}</p>
          <p className="my-2 text-ink-700">{modular.summary}</p>
          <Link className="font-semibold text-emerald-700 hover:underline" to={modular.url}>
            {t('assistant.commerce.openConfigurator')}
          </Link>
        </section>
      )}
    </div>
  );
}
