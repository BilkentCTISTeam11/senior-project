import { useQuery } from '@tanstack/react-query';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate, useSearchParams } from 'react-router';
import { z } from 'zod';
import { useAuthStore } from '../../auth/auth.store';
import { api } from '../../api/client';
import { useProduct } from '../../catalog/catalog.api';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { Card } from '../../components/ui/Card';
import { PageHeader } from '../../components/ui/PageHeader';
import { TextArea } from '../../components/ui/Field';
import { CheckoutSafetyNotice } from '../../messaging/CheckoutSafetyNotice';
import { useOpenThread } from '../../messaging/messaging.api';
import { toErrorText } from '../../lib/errorText';
import { showToast } from '../../components/ui/Toast';
import { partitionVendors, sendDesignInquiries } from '../../messaging/designInquiry';

/**
 * Compose the first message: from a product page (?product=slug) or from a design's cost
 * summary (?design=id → one thread per vendor in the design, each with the snapshot attached).
 */
const chatInquirySchema = z
  .object({
    userId: z.string().min(1).max(128),
    productId: z.string().uuid(),
    body: z.string().trim().min(1).max(2000),
  })
  .strict();
export function NewMessagePage() {
  const userId = useAuthStore((state) => state.principal?.id ?? null);
  const [params] = useSearchParams();
  return (
    <NewMessageSession
      key={`${userId ?? 'anonymous'}:${params.get('product') ?? ''}:${params.get('design') ?? ''}`}
      userId={userId}
    />
  );
}
function NewMessageSession({ userId }: { userId: string | null }) {
  const { t } = useTranslation();
  const [params] = useSearchParams();
  const navigate = useNavigate();
  const location = useLocation();
  const consumed = useRef<string | null>(null);
  const productSlug = params.get('product') ?? undefined;
  const designId = params.get('design') ?? undefined;
  const product = useProduct(productSlug);
  const design = useQuery({
    queryKey: ['design', designId],
    queryFn: () =>
      api<{
        id: string;
        name: string;
        cost: {
          vendors: {
            vendorId: string;
            companyName: string;
            itemCount: number;
            subtotal: number;
            /** F15: false = the vendor switched inquiries off (absent on an older API = accepts). */
            acceptsInquiries?: boolean;
          }[];
          currency: string;
        };
      }>(`/designs/${designId}`),
    enabled: Boolean(designId),
  });
  const open = useOpenThread();
  const [draftState, setDraftState] = useState(() => ({
    key: location.key,
    draft: chatInquirySchema.safeParse(
      (location.state as { chatInquiry?: unknown } | null)?.chatInquiry,
    ).data,
    editedBody: null as string | null,
  }));
  const incomingState = location.state as Record<string, unknown> | null;
  if (
    incomingState &&
    Object.hasOwn(incomingState, 'chatInquiry') &&
    draftState.key !== location.key
  ) {
    // A fresh navigation intent replaces the previous editable draft, even on the same product route.
    setDraftState({
      key: location.key,
      draft: chatInquirySchema.safeParse(incomingState.chatInquiry).data,
      editedBody: null,
    });
  }
  const { draft, editedBody } = draftState;
  const setBody = (value: string) => setDraftState((old) => ({ ...old, editedBody: value }));
  const body =
    editedBody ??
    (draft &&
    userId &&
    draft.userId === userId &&
    draft.productId === product.data?.id &&
    product.data?.slug === productSlug &&
    !designId
      ? draft.body
      : '');
  useEffect(() => {
    const state = location.state as Record<string, unknown> | null;
    if (consumed.current === location.key || !state || !Object.hasOwn(state, 'chatInquiry')) return;
    const intent = chatInquirySchema.safeParse(state.chatInquiry);
    // Valid drafts wait for the canonical product. Invalid/account-mismatched state is cleared immediately.
    if (
      intent.success &&
      intent.data.userId === userId &&
      productSlug &&
      !product.data &&
      !product.isError
    )
      return;
    consumed.current = location.key;
    const { chatInquiry: _draft, ...rest } = state;
    void navigate(
      { pathname: location.pathname, search: location.search, hash: location.hash },
      { replace: true, state: Object.keys(rest).length ? rest : null },
    );
  }, [designId, location, navigate, product.data, product.isError, productSlug, userId]);
  const [error, setError] = useState<string | null>(null);
  const [raceSkipped, setRaceSkipped] = useState<string[]>([]);
  const { sendable, skipped: skippedUpFront } = partitionVendors(design.data?.cost.vendors ?? []);

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    setError(null);
    setRaceSkipped([]);
    try {
      if (product.data) {
        const res = await open.mutateAsync({ productId: product.data.id, body, designId });
        navigate(`/messages/${res.thread.id}`, { replace: true });
      } else if (design.data) {
        // One thread per vendor so each store receives only the question relevant to it. Vendors that do not accept
        // messages are skipped up front; a 409 INQUIRY_DISABLED mid-loop (a race) skips that vendor the same way.
        const { threadIds, skipped } = await sendDesignInquiries(sendable, (v) =>
          open.mutateAsync({ vendorId: v.vendorId, body, designId }),
        );
        const allSkipped = [...skippedUpFront, ...skipped];
        if (threadIds.length === 0) {
          setRaceSkipped(skipped.map((v) => v.companyName));
          return;
        }
        if (allSkipped.length > 0)
          showToast(
            t('messages.vendorsSkipped', {
              names: allSkipped.map((v) => v.companyName).join(', '),
            }),
          );
        navigate(`/messages/${threadIds[0]}`, { replace: true });
      }
    } catch (err) {
      setError(toErrorText(t, err));
    }
  };

  const canContact = product.data
    ? !product.data.displayOnly && product.data.vendor.contactPrefs?.inquiry !== false
    : Boolean(design.data && sendable.length > 0);
  const target = product.data
    ? product.data.vendor.companyName
    : design.data
      ? sendable.map((v) => v.companyName).join(', ')
      : '';

  return (
    <form onSubmit={submit} className="mx-auto max-w-lg space-y-4">
      <PageHeader title={t('messages.newTitle')} back />
      {product.data && (
        <Card className="flex items-center gap-3 p-3">
          <div className="size-12 shrink-0 overflow-hidden rounded-lg bg-ink-100">
            {product.data.images[0] && (
              <img src={product.data.images[0].url} alt="" className="size-full object-cover" />
            )}
          </div>
          <div className="min-w-0">
            <p className="truncate font-medium">{product.data.name}</p>
            <p className="text-sm text-ink-500">{product.data.vendor.companyName}</p>
          </div>
        </Card>
      )}
      {design.data && (
        <Card className="p-3 text-sm">
          <p className="font-medium">{t('messages.aboutDesign', { name: design.data.name })}</p>
          <ul className="mt-1 text-ink-700">
            {design.data.cost.vendors.map((v) => (
              <li key={v.vendorId}>
                {v.companyName} · {t('vendorPublic.listings', { count: v.itemCount })}
              </li>
            ))}
          </ul>
          <p className="mt-1 text-xs text-ink-500">{t('messages.designAttachedNote')}</p>
        </Card>
      )}
      {design.data && design.data.cost.vendors.length === 0 && (
        <Alert tone="warning">{t('editor.costEmpty')}</Alert>
      )}
      {(skippedUpFront.length > 0 || raceSkipped.length > 0) && (
        <Alert tone="warning">
          {t('messages.vendorsSkipped', {
            names: [...skippedUpFront.map((v) => v.companyName), ...raceSkipped].join(', '),
          })}
        </Alert>
      )}
      {/* S5: a display product is never inquired about (deep links still reach this page). */}
      {product.data?.displayOnly ? (
        <Alert tone="warning">{t('apiErrors.PRODUCT_DISPLAY_ONLY')}</Alert>
      ) : (
        product.data?.vendor.contactPrefs?.inquiry === false && (
          <Alert tone="warning">{t('apiErrors.INQUIRY_DISABLED')}</Alert>
        )
      )}
      {error && <Alert tone="danger">{error}</Alert>}
      {canContact && <CheckoutSafetyNotice />}
      <TextArea
        label={t('messages.to', { name: target })}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        required
        minLength={1}
        maxLength={4000}
        placeholder={t('messages.placeholder')}
      />
      <Button
        type="submit"
        block
        loading={open.isPending}
        disabled={!body.trim() || !canContact}
      >
        {t('messages.send')}
      </Button>
    </form>
  );
}
