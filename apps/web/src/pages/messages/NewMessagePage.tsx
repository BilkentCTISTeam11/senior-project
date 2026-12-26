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
import { isGone, isNotFound, isUnclear, reasonText, sendErrorText } from '../../messaging/sendError';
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
  const setBody = (value: string) => {
    setDraftState((old) => ({ ...old, editedBody: value }));
    setError(null);
  };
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
  // An answer can come after the person left this page.
  const here = useRef(false);
  useEffect(() => {
    here.current = true;
    return () => {
      here.current = false;
    };
  }, []);
  const samePerson = () => (useAuthStore.getState().principal?.id ?? null) === userId;
  /** A send found out that the product or the design is gone. */
  const [gone, setGone] = useState(false);
  // GENEL-24: who has this message already (with the conversation it opened), who may have it because no answer came, and who
  // turned out to take none, so that another try goes to the rest only.
  const [sent, setSent] = useState<{ vendorId: string; companyName: string; threadId: string }[]>([]);
  const [unsure, setUnsure] = useState<string[]>([]);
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

  /** Who has the message, who may have it, and who does not. */
  const outcome = (has: { companyName: string }[], may: { companyName: string }[], not: { companyName: string }[]) =>
    [
      ['messages.sentTo', has] as const,
      ['messages.unsureTo', may] as const,
      ['messages.notSentTo', not] as const,
    ].flatMap(([key, list]) => (list.length > 0 ? [t(key, { names: names(list) })] : []));
  /** The person left this page before the answer: they are told, and stay where they are. */
  const tellOutcome = (...lists: Parameters<typeof outcome>) => showToast(outcome(...lists).join(' · '), 6000);

  const askProduct = async ({ id, vendor }: { id: string; vendor: { id: string; companyName: string } }) => {
    try {
      const res = await open.mutateAsync({ productId: id, body, designId });
      if (here.current) navigate(`/messages/${res.thread.id}`, { replace: true });
      else if (samePerson()) tellOutcome([vendor], [], []);
    } catch (err) {
      if (!samePerson()) return;
      if (!here.current) tellOutcome([], isUnclear(err) ? [vendor] : [], isUnclear(err) ? [] : [vendor]);
      else if (isNotFound(err) && (await isGone(`/products/${productSlug}`))) setGone(true);
      else {
        setUnsure(isUnclear(err) ? [vendor.id] : []);
        setError(sendErrorText(t, err));
      }
    }
  };

  // One thread per vendor so each store receives only the question relevant to it. Vendors that do not accept messages are
  // skipped up front; one that stopped meanwhile (409), or is gone (404), is skipped the same way.
  const askVendors = async () => {
    const result = await sendDesignInquiries(remaining, (v) => {
      // The loop outlives the page: it must not go on in another person's name.
      if (!samePerson()) throw new Error('signed out');
      return open.mutateAsync({ vendorId: v.vendorId, body, designId });
    });
    if (!samePerson()) return;
    const reached = [
      ...sent,
      ...result.sent.map(({ vendorId, companyName }, i) => ({ vendorId, companyName, threadId: result.threadIds[i]! })),
    ];
    const may = result.failed.filter((v, i) => (i === 0 && isUnclear(result.error)) || unsure.includes(v.vendorId));
    const without = vendors.filter((v) => ![...reached, ...may].some((r) => r.vendorId === v.vendorId));
    // Before the read below: whatever comes of it, these shops have the message.
    setSent(reached);
    setUnsure(may.map((v) => v.vendorId));
    // The API answers 404 for a deleted design as well. Null = it could not be read, so nothing is said about these shops.
    const designGone = result.notFound.length > 0 ? await isGone(`/designs/${designId}`) : false;
    if (!here.current) {
      if (samePerson()) tellOutcome(reached, may, without);
      return;
    }
    if (designGone) {
      if (!reached[0]) setGone(true);
      else {
        showToast([t('messages.designGone'), ...outcome([], may, without)].join(' '), 6000);
        navigate(`/messages/${reached[0].threadId}`, { replace: true });
      }
      return;
    }
    const skipped = designGone === null ? result.skipped : [...result.skipped, ...result.notFound];
    setRaceSkipped((old) => [...old, ...skipped.map((v) => v.vendorId)]);
    if (result.failed.length > 0) {
      const plain = reached.length > 0 && !isUnclear(result.error);
      setError(plain ? reasonText(t, result.error) : sendErrorText(t, result.error));
      return;
    }
    if (designGone === null) {
      setError(`${reached.length > 0 ? '' : `${t('messages.notSent')} `}${t('messages.unreachable')}`);
      return;
    }
    if (!reached[0]) return;
    const left = names([skippedUpFront, sendable.filter((v) => raceSkipped.includes(v.vendorId)), skipped].flat());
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
      await (product.data ? askProduct(product.data) : askVendors());
    } finally {
      sending.current = false;
      setBusy(false);
    }
  };

  // Some shops have the message, or may have it, and others do not: said as long as it is so, also while the text is edited.
  const partly = remaining.length > 0 && (sent.length > 0 || (unsure.length > 0 && remaining.length > 1));
  const target = product.data
    ? product.data.vendor.companyName
    : design.data
      ? names(remaining.length > 0 ? remaining : vendors)
      : '';

  const asked = productSlug ? product : designId ? design : null;
  if (!asked || gone || isNotFound(asked.error))
    return (
      <Notice
        focus={gone}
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
      {!busy && (error || partly) && (
        <Alert tone="danger" className="space-y-1">
          {partly &&
            outcome(
              sent,
              remaining.filter((v) => unsure.includes(v.vendorId)),
              remaining.filter((v) => !unsure.includes(v.vendorId)),
            ).map((line) => <p key={line} className="font-semibold">{line}</p>)}
          {error && <p>{error}</p>}
          {unsure.length > 0 && (
            // A new tab: this page holds the text and the list of who has it.
            <a href="/messages" target="_blank" rel="noopener noreferrer" className="inline-flex min-h-11 items-center font-semibold underline">
              {t('messages.lookInNewTab')}
            </a>
          )}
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
function Notice({ text, action, alert, focus }: { text: string; action: ReactNode; alert?: boolean; focus?: boolean }) {
  const { t } = useTranslation();
  const line = useRef<HTMLParagraphElement>(null);
  // In the place of the form that was just sent: the focus was in it, and a screen reader reads what it lands on.
  useEffect(() => {
    if (focus) line.current?.focus();
  }, [focus]);
  return (
    <div className="mx-auto max-w-lg">
      <PageHeader title={t('messages.newTitle')} back />
      <div className="flex flex-col items-center gap-3 py-12 text-center">
        <MessageSquare className="size-8 text-ink-300" aria-hidden />
        <p ref={line} tabIndex={-1} role={alert ? 'alert' : 'status'} className="text-ink-700 focus:outline-none">{text}</p>
        {action}
      </div>
    </div>
  );
}
