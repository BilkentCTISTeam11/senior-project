import { useQuery } from '@tanstack/react-query';
import { MessageSquare } from 'lucide-react';
import { type FormEvent, type ReactNode, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useLocation, useNavigate, useSearchParams } from 'react-router';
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
import { isNotFound, notSentText, reasonText } from '../../messaging/sendError';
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
  const [busy, setBusy] = useState(false);
  const sending = useRef(false);
  // GENEL-24: who has this message already (with the conversation it opened) and who turned out to take none, so that another
  // try goes to the rest only.
  const [sent, setSent] = useState<{ vendorId: string; companyName: string; threadId: string }[]>([]);
  const [raceSkipped, setRaceSkipped] = useState<string[]>([]);
  const vendors = design.data?.cost.vendors ?? [];
  const { sendable, skipped: skippedUpFront } = partitionVendors(vendors);
  const remaining = sendable.filter(
    (v) => !raceSkipped.includes(v.vendorId) && !sent.some((s) => s.vendorId === v.vendorId),
  );
  const names = (list: { companyName: string }[]) => list.map((v) => v.companyName).join(', ');
  const skippedNames = names([
    ...skippedUpFront,
    ...sendable.filter((v) => raceSkipped.includes(v.vendorId)),
  ]);

  const askProduct = async (productId: string) => {
    try {
      const res = await open.mutateAsync({ productId, body, designId });
      navigate(`/messages/${res.thread.id}`, { replace: true });
    } catch (err) {
      // No longer public: the page says so itself once it has read the product again.
      if (isNotFound(err) && isNotFound((await product.refetch()).error)) return;
      setError(notSentText(t, err));
    }
  };

  // One thread per vendor so each store receives only the question relevant to it. Vendors that do not accept messages are
  // skipped up front; one that stopped meanwhile (409), or is gone (404), is skipped the same way.
  const askVendors = async () => {
    const result = await sendDesignInquiries(remaining, (v) =>
      open.mutateAsync({ vendorId: v.vendorId, body, designId }),
    );
    // The API answers 404 for a deleted design as well.
    const designGone = result.skipped.length > 0 && isNotFound((await design.refetch()).error);
    const reached = [
      ...sent,
      ...result.sent.map(({ vendorId, companyName }, i) => ({ vendorId, companyName, threadId: result.threadIds[i]! })),
    ];
    setSent(reached);
    if (designGone) {
      if (reached[0]) {
        showToast(`${t('messages.designGone')} ${t('messages.notSentTo', { names: names([...result.skipped, ...result.failed]) })}`, 4000);
        navigate(`/messages/${reached[0].threadId}`, { replace: true });
      }
      return;
    }
    setRaceSkipped((old) => [...old, ...result.skipped.map((v) => v.vendorId)]);
    if (result.failed.length > 0) {
      setError(reached.length > 0 ? reasonText(t, result.error) : notSentText(t, result.error));
      return;
    }
    if (!reached[0]) return;
    const left = names([skippedUpFront, sendable.filter((v) => raceSkipped.includes(v.vendorId)), result.skipped].flat());
    if (left) showToast(t('messages.vendorsSkipped', { names: left }), 4000);
    navigate(`/messages/${reached[0].threadId}`, { replace: true });
  };

  const canContact = product.data
    ? !product.data.displayOnly && product.data.vendor.contactPrefs?.inquiry !== false
    : remaining.length > 0;

  const submit = async (e: FormEvent) => {
    e.preventDefault();
    // The ref, not the state: a second submit can come before the next render.
    if (!body.trim() || !canContact || sending.current) return;
    sending.current = true;
    setBusy(true);
    setError(null);
    try {
      await (product.data ? askProduct(product.data.id) : askVendors());
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  const target = product.data
    ? product.data.vendor.companyName
    : design.data
      ? names(remaining.length > 0 ? remaining : vendors)
      : '';

  const asked = productSlug ? product : designId ? design : null;
  if (!asked || isNotFound(asked.error))
    return (
      <Notice
        text={t(!asked ? 'apiErrors.VENDOR_REQUIRED' : productSlug ? 'messages.productGone' : 'messages.designGone')}
        action={
          <Link to={asked && !productSlug ? '/rooms' : '/search'} className={wayOn}>
            {t(asked && !productSlug ? 'messages.toRooms' : 'messages.toProducts')}
          </Link>
        }
      />
    );
  if (!asked.data)
    return asked.isError ? (
      <Notice
        alert
        text={reasonText(t, asked.error)}
        action={<Button variant="secondary" onClick={() => void asked.refetch()}>{t('common.retry')}</Button>}
      />
    ) : (
      <p className="mx-auto max-w-lg text-ink-500">{t('common.loading')}</p>
    );

  return (
    <form onSubmit={submit} className="mx-auto max-w-lg space-y-4 break-words">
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
      {skippedNames && (
        <Alert tone="warning">{t('messages.vendorsSkipped', { names: skippedNames })}</Alert>
      )}
      {/* S5: a display product is never inquired about (deep links still reach this page). */}
      {product.data?.displayOnly ? (
        <Alert tone="warning">{t('apiErrors.PRODUCT_DISPLAY_ONLY')}</Alert>
      ) : (
        product.data?.vendor.contactPrefs?.inquiry === false && (
          <Alert tone="warning">{t('apiErrors.INQUIRY_DISABLED')}</Alert>
        )
      )}
      {error && (
        <Alert tone="danger" className="space-y-1">
          {sent.length > 0 && <p>{t('messages.sentTo', { names: names(sent) })}</p>}
          {sent.length > 0 && <p className="font-semibold">{t('messages.notSentTo', { names: names(remaining) })}</p>}
          <p>{error}</p>
        </Alert>
      )}
      {canContact && <CheckoutSafetyNotice />}
      <TextArea
        label={t('messages.to', { name: target })}
        value={body}
        onChange={(e) => setBody(e.target.value)}
        readOnly={busy}
        required
        minLength={1}
        maxLength={4000}
        placeholder={t('messages.placeholder')}
      />
      <Button
        type="submit"
        block
        loading={busy}
        disabled={!body.trim() || !canContact}
      >
        {t(sent.length > 0 ? 'messages.sendRest' : 'messages.send')}
      </Button>
    </form>
  );
}

const wayOn =
  'inline-flex min-h-11 items-center text-sm font-semibold text-emerald-600 underline-offset-2 hover:underline';

/** Nothing to write about: the reason and a way on, instead of an empty form (GENEL-24). */
function Notice({ text, action, alert }: { text: string; action: ReactNode; alert?: boolean }) {
  const { t } = useTranslation();
  return (
    <div className="mx-auto max-w-lg">
      <PageHeader title={t('messages.newTitle')} back />
      <div className="flex flex-col items-center gap-3 py-12 text-center">
        <MessageSquare className="size-8 text-ink-300" aria-hidden />
        <p role={alert ? 'alert' : 'status'} className="text-ink-700">{text}</p>
        {action}
      </div>
    </div>
  );
}
