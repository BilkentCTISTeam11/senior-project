import { useEffect, useRef, useState, type FormEvent } from 'react';
import {
  AlertCircle,
  ArrowUp,
  ArrowUpRight,
  Check,
  ChevronDown,
  History,
  ImagePlus,
  X,
  Loader2,
  Lock,
  Plus,
  Scale,
  Sofa,
  Sparkles,
  Square,
  Trash2,
  Wallet,
} from 'lucide-react';
import { Link } from 'react-router';
import { z } from 'zod';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../auth/auth.store';
import { FavoriteToggleButton } from '../components/catalog/FavoriteButton';
import { DesignCards, parsePlacement, parseFit, parseBudget } from './DesignCards';
import { CommerceCards, parseInquiry, parseModular } from './CommerceCards';
import { ChatText } from './ChatText';
import { StoreMiniMap } from './StoreMiniMap';
import {
  ChatApiError,
  chatFetch,
  chatJson,
  endChatSessionIfRevoked,
  type ChatMessage,
  type ChatMode,
  type ChatStatus,
  type Conversation,
  type ProductCard,
  type StoreMap,
} from './chat.api';
import { readChatEvents, type ChatEvent } from './sse';

const upgradeDetailsSchema = z.object({
  currentPlan: z
    .object({
      id: z.string().min(1).max(128),
      code: z.string().min(1).max(128),
      name: z.string().min(1).max(200),
    })
    .strict()
    .optional(),
  requiredTier: z.enum(['fast', 'balanced', 'strong']).optional(),
});
type UpgradeDetails = z.infer<typeof upgradeDetailsSchema>;
function upgradeDetails(data: unknown): UpgradeDetails {
  const parsed = upgradeDetailsSchema.safeParse(data);
  return parsed.success ? parsed.data : {};
}
const modes: ChatMode[] = ['auto', 'fast', 'balanced', 'strong'];
const toolNames = [
  'search_products',
  'get_product',
  'compare_products',
  'vendor_locations',
  'get_my_rooms',
  'get_my_design',
  'check_fit',
  'propose_placement',
  'plan_budget',
  'delegate',
  'draft_inquiry',
  'configure_modular',
  'visual_search',
];
interface ConversationPage {
  items: Conversation[];
  page: number;
  hasMore: boolean;
}

export function Assistant({
  designId,
  onPlacementConfirmed,
}: { designId?: string; onPlacementConfirmed?: () => void } = {}) {
  const identity = useAuthStore((state) => state.principal?.id ?? null);
  // A session owns all in-memory history and requests. An account change destroys the whole session.
  return (
    <AssistantSession
      key={`${identity ?? 'anonymous'}:${designId ?? ''}`}
      authenticated={identity !== null}
      designId={designId}
      onPlacementConfirmed={onPlacementConfirmed}
    />
  );
}

function AssistantSession({
  authenticated,
  designId,
  onPlacementConfirmed,
}: {
  authenticated: boolean;
  designId?: string;
  onPlacementConfirmed?: () => void;
}) {
  const { t, i18n } = useTranslation();
  const [config, setConfig] = useState<{ enabled: boolean; anonymousEnabled: boolean } | null>(
    null,
  );
  const [status, setStatus] = useState<ChatStatus | null>(null);
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [conversation, setConversation] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState('');
  const [imageConsent, setImageConsent] = useState(false);
  const [photo, setPhoto] = useState<{ mediaType: string; data: string } | null>(null);
  const [readingPhoto, setReadingPhoto] = useState(false);
  const photoInput = useRef<HTMLInputElement>(null);
  const photoReader = useRef<FileReader | null>(null);
  const photoGeneration = useRef(0);
  function clearPhoto() {
    photoGeneration.current++;
    photoReader.current?.abort();
    photoReader.current = null;
    setPhoto(null);
    setReadingPhoto(false);
    if (photoInput.current) photoInput.current.value = '';
  }
  function choosePhoto(file: File | undefined) {
    clearPhoto();
    if (!file || !authenticated || !imageConsent) return;
    if (!['image/jpeg', 'image/png', 'image/webp'].includes(file.type)) {
      setError('IMAGE_INVALID');
      return;
    }
    if (!file.size || file.size > 4 * 1024 * 1024) {
      setError('IMAGE_TOO_LARGE');
      return;
    }
    const generation = photoGeneration.current;
    const reader = new FileReader();
    photoReader.current = reader;
    setReadingPhoto(true);
    setError(null);
    reader.onload = () => {
      if (generation !== photoGeneration.current) return;
      const value = typeof reader.result === 'string' ? reader.result : '';
      const prefix = `data:${file.type};base64,`;
      if (value.startsWith(prefix) && value.length > prefix.length)
        setPhoto({ mediaType: file.type, data: value.slice(prefix.length) });
      else setError('IMAGE_INVALID');
      setReadingPhoto(false);
      photoReader.current = null;
    };
    reader.onerror = () => {
      if (generation !== photoGeneration.current) return;
      setError('IMAGE_INVALID');
      setReadingPhoto(false);
      photoReader.current = null;
    };
    reader.readAsDataURL(file);
  }
  useEffect(
    () => () => {
      photoGeneration.current++;
      photoReader.current?.abort();
    },
    [],
  );
  const [mode, setMode] = useState<ChatMode>(authenticated ? 'auto' : 'fast');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [upgradeInfo, setUpgradeInfo] = useState<UpgradeDetails>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [tools, setTools] = useState<Record<string, string>>({});
  const [tier, setTier] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const editor = useRef<HTMLTextAreaElement>(null);
  const list = async (signal: AbortSignal, next = 1, append = false) => {
    const data = await chatJson<ConversationPage>(`/conversations?page=${next}`, signal);
    if (signal.aborted) return;
    setConversations((old) => (append ? [...old, ...data.items] : data.items));
    setPage(data.page);
    setHasMore(data.hasMore);
  };
  useEffect(() => {
    const init = new AbortController();
    void (async () => {
      try {
        const settings = await chatJson<{ enabled: boolean; anonymousEnabled: boolean }>(
          '/config',
          init.signal,
        );
        if (init.signal.aborted) return;
        setConfig(settings);
        if (authenticated && settings.enabled) {
          const [entitlement, history] = await Promise.all([
            chatJson<ChatStatus>('/status', init.signal),
            chatJson<ConversationPage>('/conversations?page=1', init.signal),
          ]);
          if (init.signal.aborted) return;
          setStatus(entitlement);
          setConversations(history.items);
          setHasMore(history.hasMore);
        }
      } catch (failure) {
        if (!init.signal.aborted)
          setError(failure instanceof ChatApiError ? failure.code : 'CHAT_FAILED');
      } finally {
        if (!init.signal.aborted) setLoading(false);
      }
    })();
    return () => {
      init.abort();
      active.current?.abort();
    };
  }, [authenticated]);
  // Scroll only the message log: scrollIntoView would also scroll the page (and every scrolling ancestor), which pushed
  // the full-page assistant up and out of view while an answer streamed.
  useEffect(() => {
    const box = log.current;
    if (box) box.scrollTop = box.scrollHeight;
  }, [messages, tools]);

  function start() {
    active.current?.abort();
    const next = new AbortController();
    active.current = next;
    return next;
  }
  function reset() {
    active.current?.abort();
    setBusy(false);
    setLoading(false);
    setConversation(null);
    setMessages([]);
    setInput('');
    clearPhoto();
    setImageConsent(false);
    setError(null);
    setUpgradeInfo({});
    setNotice(null);
    setTools({});
    setTier(null);
  }
  async function select(id: string) {
    clearPhoto();
    setImageConsent(false);
    const run = start();
    setBusy(false);
    setLoading(true);
    setMessages([]);
    setConversation(id);
    setError(null);
    setUpgradeInfo({});
    setNotice(null);
    setTools({});
    setTier(null);
    try {
      const data = await chatJson<{ messages: ChatMessage[] }>(
        `/conversations/${encodeURIComponent(id)}`,
        run.signal,
      );
      if (!run.signal.aborted) setMessages(data.messages);
    } catch (failure) {
      if (!run.signal.aborted)
        setError(failure instanceof ChatApiError ? failure.code : 'CHAT_FAILED');
    } finally {
      if (!run.signal.aborted) setLoading(false);
    }
  }
  async function remove(id: string) {
    const run = start();
    setBusy(false);
    setLoading(false);
    if (id === conversation) {
      setConversation(null);
      setMessages([]);
    }
    try {
      await chatJson<void>(
        `/conversations/${encodeURIComponent(id)}`,
        run.signal,
        undefined,
        'DELETE',
      );
      if (!run.signal.aborted) await list(run.signal);
    } catch (failure) {
      if (!run.signal.aborted)
        setError(failure instanceof ChatApiError ? failure.code : 'CHAT_FAILED');
    }
  }
  const allowed = config?.enabled && (authenticated ? status?.enabled : config.anonymousEnabled);
  async function send(event?: FormEvent, prompt?: string) {
    event?.preventDefault();
    const attachedPhoto = authenticated && imageConsent ? photo : null;
    const text = (prompt ?? input).trim() || (attachedPhoto ? t('assistant.photo.prompt') : '');
    if (!text || text.length > 4000 || busy || loading || readingPhoto || !allowed) return;
    if (authenticated && mode !== 'auto' && !status?.tiers.includes(mode)) {
      setError('CHAT_UPGRADE_REQUIRED');
      setUpgradeInfo(upgradeDetails({ currentPlan: status?.currentPlan, requiredTier: mode }));
      return;
    }
    const run = start();
    const assistantId = crypto.randomUUID();
    // Failed requests can leave an empty assistant bubble; only complete pairs form anonymous model history.
    const history: { role: 'user' | 'assistant'; text: string }[] = [];
    for (let index = 0; index < messages.length - 1; index++) {
      const user = messages[index]!;
      const answer = messages[index + 1]!;
      if (user.role === 'user' && answer.role === 'assistant' && answer.text.trim()) {
        history.push({ role: 'user', text: user.text }, { role: 'assistant', text: answer.text });
        index++;
      }
    }
    if (!authenticated && history.length >= 20) {
      setError('CHAT_TOO_LONG');
      return;
    }
    setBusy(true);
    setError(null);
    setUpgradeInfo({});
    setNotice(null);
    setTools({});
    setInput('');
    clearPhoto();
    let terminal = false;
    const update = (fn: (row: ChatMessage) => ChatMessage) => {
      if (!run.signal.aborted)
        setMessages((old) => old.map((row) => (row.id === assistantId ? fn(row) : row)));
    };
    try {
      if (authenticated) {
        // Refresh an expired access token through a read before the spending POST; the POST itself is never replayed.
        const refreshed = await chatJson<ChatStatus>('/status', run.signal);
        if (run.signal.aborted) return;
        setStatus(refreshed);
      }
      let id = conversation;
      if (authenticated && !id) {
        const created = await chatJson<{ id: string }>('/conversations', run.signal, {});
        if (run.signal.aborted) return;
        id = created.id;
        setConversation(id);
      }
      if (run.signal.aborted) return;
      setMessages((old) => [
        ...old,
        {
          id: crypto.randomUUID(),
          role: 'user',
          text: attachedPhoto ? `${text}\n${t('assistant.photo.placeholder')}` : text,
          products: [],
        },
        { id: assistantId, role: 'assistant', text: '', products: [] },
      ]);
      const response = await chatFetch(
        authenticated
          ? `/conversations/${encodeURIComponent(id!)}/messages`
          : '/anonymous/messages',
        run.signal,
        authenticated
          ? {
              text,
              mode,
              ...(designId ? { designId } : {}),
              ...(attachedPhoto ? { image: attachedPhoto, imageConsent: true } : {}),
            }
          : { text, mode: 'fast', history },
      );
      if (!response.body || !response.headers.get('content-type')?.includes('text/event-stream'))
        throw new ChatApiError('CHAT_FAILED');
      const receive = ({ event: name, data }: ChatEvent) => {
        if (run.signal.aborted || terminal) return;
        if (name === 'delta' && typeof data.text === 'string')
          update((row) => ({ ...row, text: row.text + data.text }));
        if (name === 'tier' && typeof data.tier === 'string') {
          setTier(data.tier);
          update((row) => ({ ...row, tier: data.tier as string }));
        }
        if (name === 'placement' && authenticated) {
          const placement = parsePlacement(data);
          if (placement) update((row) => ({ ...row, placement }));
        }
        if (name === 'inquiry' && authenticated) {
          const inquiry = parseInquiry(data);
          if (inquiry) update((row) => ({ ...row, inquiries: [...(row.inquiries ?? []), inquiry].slice(0, 3) }));
        }
        if (name === 'modular' && authenticated) {
          const modular = parseModular(data);
          if (modular) update((row) => ({ ...row, modular }));
        }
        if (name === 'fit' && authenticated) {
          const fit = parseFit(data);
          if (fit) update((row) => ({ ...row, fit }));
        }
        if (name === 'budget' && authenticated) {
          const budget = parseBudget(data);
          if (budget) update((row) => ({ ...row, budget }));
        }
        if (name === 'products' && Array.isArray(data.items))
          update((row) => ({ ...row, products: (data.items as ProductCard[]).slice(0, 10) }));
        if (
          name === 'map' &&
          typeof data.vendorSlug === 'string' &&
          Array.isArray(data.locations) &&
          data.locations.length
        )
          update((row) => ({ ...row, map: data as unknown as StoreMap }));
        if (
          name === 'tool' &&
          typeof data.name === 'string' &&
          toolNames.includes(data.name) &&
          ['started', 'done', 'error'].includes(String(data.status))
        ) {
          setTools((old) => ({ ...old, [data.name as string]: String(data.status) }));
        }
        if (name === 'notice' && typeof data.code === 'string') {
          if (data.code === 'reset_text')
            update((row) => ({
              ...row,
              text: '',
              products: [],
              placement: undefined,
              fit: undefined,
              budget: undefined,
              inquiries: undefined,
              modular: undefined,
            }));
          else if (['tier_capped', 'refusal', 'max_tokens'].includes(data.code))
            setNotice(data.code);
          if (data.code === 'max_tokens') update((row) => ({ ...row, truncated: true }));
        }
        if (name === 'usage')
          setStatus((old) =>
            old
              ? {
                  ...old,
                  ...(typeof data.creditsUsed === 'number'
                    ? { creditsUsed: data.creditsUsed }
                    : {}),
                  ...(typeof data.creditsLeft === 'number'
                    ? { creditsLeft: data.creditsLeft }
                    : {}),
                  ...(typeof data.dailyLeft === 'number' ? { dailyLeft: data.dailyLeft } : {}),
                }
              : old,
          );
        if (name === 'error') {
          if (typeof data.code === 'string') endChatSessionIfRevoked(data.code);
          terminal = true;
          setError(typeof data.code === 'string' ? data.code : 'CHAT_FAILED');
          setUpgradeInfo(upgradeDetails(data));
          update((row) => ({
            ...row,
            truncated: Boolean(row.text),
            inquiries: undefined,
            modular: undefined,
          }));
        }
        if (name === 'done') terminal = true;
      };
      await readChatEvents(response.body, receive, run.signal);
      if (!terminal && !run.signal.aborted) throw new ChatApiError('CHAT_FAILED');
      if (authenticated && !run.signal.aborted) await list(run.signal).catch(() => undefined);
    } catch (failure) {
      if (!run.signal.aborted) {
        setError(failure instanceof ChatApiError ? failure.code : 'CHAT_FAILED');
        update((row) => ({
          ...row,
          truncated: Boolean(row.text),
          inquiries: undefined,
          modular: undefined,
        }));
      }
    } finally {
      if (!run.signal.aborted) {
        setBusy(false);
        editor.current?.focus();
      }
    }
  }
  const errorKey =
    error &&
    [
      'CHAT_UPGRADE_REQUIRED',
      'CHAT_CREDITS_EXHAUSTED',
      'CHAT_DAILY_LIMIT',
      'CHAT_TOO_LONG',
      'AI_NOT_CONFIGURED',
      'AI_BUDGET_EXCEEDED',
      'CHAT_FAILED',
      'CHAT_DISABLED',
      'AI_RATE_LIMITED',
      'TOKEN_INVALID',
      'NOT_FOUND',
      'IMAGE_INVALID',
      'IMAGE_TOO_LARGE',
      'IMAGE_CONSENT_REQUIRED',
      'IMAGE_REQUIRED',
      'IMAGES_NOT_ALLOWED',
    ].includes(error)
      ? error
      : 'CHAT_FAILED';
  const upgrade =
    error === 'CHAT_UPGRADE_REQUIRED' ||
    error === 'CHAT_CREDITS_EXHAUSTED' ||
    (authenticated && status?.enabled === false);
  const promptIcons = { chairs: Sofa, compare: Scale, budget: Wallet } as const;
  const lockedMode = (value: ChatMode) =>
    !authenticated ? value !== 'fast' : value !== 'auto' && !status?.tiers.includes(value);
  const canContinueFast =
    authenticated &&
    status?.enabled &&
    status.tiers.includes('fast') &&
    status.creditsLeft > 0 &&
    status.dailyLeft > 0 &&
    (!upgradeInfo.currentPlan || upgradeInfo.currentPlan.id === status.currentPlan.id) &&
    error !== 'CHAT_CREDITS_EXHAUSTED' &&
    error !== 'CHAT_DAILY_LIMIT';
  return (
    <div className="flex h-full min-h-0 flex-col bg-white">
      <div className="flex items-center justify-between gap-2 border-b border-ink-100 px-4 py-2.5">
        <div className="flex min-w-0 items-center gap-2.5">
          <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-gradient-to-br from-emerald-500 to-emerald-700 text-white shadow-sm">
            <Sparkles aria-hidden className="size-4" />
          </span>
          <span className="truncate text-sm text-ink-600">{t('assistant.subtitle')}</span>
        </div>
        <div className="flex shrink-0 items-center gap-1.5">
          {authenticated && (
            <details className="group relative">
              <summary className="flex h-9 cursor-pointer list-none items-center gap-1.5 rounded-full px-3 text-sm font-medium text-ink-700 transition-colors hover:bg-ink-100 [&::-webkit-details-marker]:hidden">
                <History aria-hidden className="size-4" />
                <span className="hidden sm:inline">{t('assistant.history')}</span>
              </summary>
              <div className="absolute right-0 top-11 z-20 w-72 rounded-2xl border border-ink-200 bg-white p-2 shadow-xl">
                <ul className="max-h-72 space-y-0.5 overflow-auto">
                  {conversations.map((row) => (
                    <li key={row.id} className="group/item flex items-center gap-1">
                      <button
                        aria-current={row.id === conversation ? 'true' : undefined}
                        className="min-w-0 flex-1 truncate rounded-xl px-3 py-2 text-left text-sm hover:bg-ink-50 aria-[current=true]:bg-emerald-50 aria-[current=true]:font-medium aria-[current=true]:text-emerald-700"
                        onClick={() => void select(row.id)}
                      >
                        {row.title || t('assistant.untitled')}
                      </button>
                      <button
                        disabled={busy}
                        className="flex size-8 shrink-0 items-center justify-center rounded-lg text-ink-400 hover:bg-danger-600/10 hover:text-danger-600 disabled:opacity-40"
                        aria-label={t('assistant.deleteTitle', {
                          title: row.title || t('assistant.untitled'),
                        })}
                        title={t('assistant.delete')}
                        onClick={() => void remove(row.id)}
                      >
                        <Trash2 aria-hidden className="size-4" />
                        <span className="sr-only">{t('assistant.delete')}</span>
                      </button>
                    </li>
                  ))}
                </ul>
                {!conversations.length && (
                  <p className="px-3 py-4 text-center text-sm text-ink-500">
                    {t('assistant.noHistory')}
                  </p>
                )}
                {hasMore && (
                  <button
                    disabled={busy || loading}
                    className="mt-1 w-full rounded-xl px-3 py-2 text-sm font-medium text-emerald-700 hover:bg-emerald-50 disabled:opacity-50"
                    onClick={() => {
                      const run = start();
                      void list(run.signal, page + 1, true).catch(() => {
                        if (!run.signal.aborted) setError('CHAT_FAILED');
                      });
                    }}
                  >
                    {t('assistant.more')}
                  </button>
                )}
              </div>
            </details>
          )}
          <button
            className="flex h-9 items-center gap-1.5 rounded-full border border-ink-200 px-3 text-sm font-medium text-ink-800 transition-colors hover:bg-ink-50"
            onClick={reset}
          >
            <Plus aria-hidden className="size-4" />
            {t('assistant.new')}
          </button>
        </div>
      </div>
      <div
        ref={log}
        className="flex-1 overflow-y-auto overscroll-contain"
        role="log"
        aria-live="polite"
        aria-label={t('assistant.messages')}
        aria-busy={busy}
      >
        <div className="mx-auto w-full max-w-2xl space-y-5 px-4 py-6">
          {loading && (
            <p role="status" className="flex items-center gap-2 text-sm text-ink-500">
              <Loader2 aria-hidden className="size-4 animate-spin" />
              {t('assistant.loading')}
            </p>
          )}
          {!loading && !messages.length && (
            <div className="flex flex-col items-center pt-6 text-center sm:pt-10">
              <span className="flex size-14 items-center justify-center rounded-2xl bg-gradient-to-br from-emerald-400 to-emerald-700 text-white shadow-lg shadow-emerald-600/20">
                <Sparkles aria-hidden className="size-7" />
              </span>
              <h2 className="mt-5 text-2xl font-semibold tracking-tight text-ink-950">
                {t('assistant.welcome')}
              </h2>
              <p className="mt-2 max-w-md text-sm text-ink-500">{t('assistant.intro')}</p>
              {allowed && (
                <div className="mt-7 grid w-full gap-2.5 sm:grid-cols-3">
                  {(['chairs', 'compare', 'budget'] as const).map((key) => {
                    const Icon = promptIcons[key];
                    return (
                      <button
                        key={key}
                        className="group flex flex-col gap-3 rounded-2xl border border-ink-200 bg-white p-4 text-left text-sm font-medium text-ink-800 shadow-sm transition-all hover:-translate-y-0.5 hover:border-emerald-300 hover:shadow-md"
                        onClick={() => void send(undefined, t(`assistant.prompts.${key}`))}
                      >
                        <Icon aria-hidden className="size-5 text-emerald-600" />
                        {t(`assistant.prompts.${key}`)}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>
          )}
          {messages.map((row) =>
            row.role === 'user' ? (
              <article key={row.id} className="flex justify-end">
                <p className="sr-only">{t('assistant.you')}</p>
                <div className="max-w-[85%] rounded-3xl rounded-br-lg bg-emerald-600 px-4 py-2.5 text-[15px] leading-relaxed text-white shadow-sm [&_a]:text-white">
                  <ChatText text={row.text} products={row.products} />
                </div>
              </article>
            ) : (
              <article key={row.id} className="flex gap-3">
                <span className="mt-0.5 flex size-8 shrink-0 items-center justify-center rounded-full bg-emerald-50 text-emerald-700 ring-1 ring-emerald-100">
                  <Sparkles aria-hidden className="size-4" />
                </span>
                <div className="min-w-0 flex-1">
                  <p className="mb-1 flex items-center gap-2 text-xs font-semibold text-ink-500">
                    {t('assistant.title')}
                    {row.tier && (
                      <span className="rounded-full bg-ink-100 px-2 py-0.5 font-medium text-ink-600">
                        {t(`assistant.modes.${row.tier}`)}
                      </span>
                    )}
                  </p>
                  <div className="text-[15px] leading-relaxed text-ink-900">
                    <ChatText text={row.text} products={row.products} />
                  </div>
                  {row.truncated && (
                    <p className="mt-2 text-xs text-ink-500">{t('assistant.partial')}</p>
                  )}
                  <DesignCards message={row} onPlacementConfirmed={onPlacementConfirmed} />
                  <CommerceCards message={row} />
                  {row.map && <StoreMiniMap map={row.map} />}
                  {row.products.length > 0 && (
                    <div className="-mx-1 mt-3 flex snap-x gap-3 overflow-x-auto px-1 pb-2">
                      {row.products.map((product) => (
                        <div
                          key={product.id}
                          className="relative flex w-52 shrink-0 snap-start flex-col overflow-hidden rounded-2xl border border-ink-200 bg-white shadow-sm transition-shadow hover:shadow-md"
                        >
                          <div className="aspect-[4/3] bg-ink-50">
                            {product.image && /^(https?:\/\/|\/[^/])/.test(product.image) && (
                              <img
                                alt=""
                                src={product.image}
                                loading="lazy"
                                className="size-full object-cover"
                              />
                            )}
                          </div>
                          {authenticated && (
                            <div className="absolute right-2 top-2">
                              <FavoriteToggleButton productId={product.id} />
                            </div>
                          )}
                          <div className="flex flex-1 flex-col gap-1 p-3">
                            <Link
                              className="line-clamp-2 text-sm font-semibold text-ink-950 hover:text-emerald-700"
                              to={`/p/${encodeURIComponent(product.slug)}`}
                            >
                              {product.name}
                            </Link>
                            <p className="truncate text-xs text-ink-500">{product.vendor}</p>
                            <p className="mt-auto pt-1 text-sm font-semibold text-ink-950">
                              {product.price === null
                                ? t('assistant.priceUnavailable')
                                : `${product.price.toLocaleString(i18n.language)} ${product.currency}`}
                            </p>
                            <Link
                              className="mt-1 inline-flex items-center gap-1 text-xs font-medium text-emerald-700 hover:underline"
                              to={`/p/${encodeURIComponent(product.slug)}`}
                            >
                              {t('assistant.viewProduct')}
                              <ArrowUpRight aria-hidden className="size-3.5" />
                            </Link>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </div>
              </article>
            ),
          )}
          {(busy || Object.keys(tools).length > 0) && (
            <div className="flex flex-wrap items-center gap-2 pl-11">
              {busy && (
                <p role="status" className="flex items-center gap-2 text-sm text-ink-500">
                  <span className="flex gap-1" aria-hidden>
                    <span className="size-1.5 animate-bounce rounded-full bg-emerald-500 [animation-delay:-0.3s]" />
                    <span className="size-1.5 animate-bounce rounded-full bg-emerald-500 [animation-delay:-0.15s]" />
                    <span className="size-1.5 animate-bounce rounded-full bg-emerald-500" />
                  </span>
                  {t('assistant.thinking')}
                </p>
              )}
              {Object.entries(tools).map(([name, state]) => (
                <p
                  key={name}
                  className="flex items-center gap-1.5 rounded-full border border-ink-200 bg-ink-50 px-3 py-1 text-xs text-ink-700"
                  role="status"
                >
                  {state === 'started' ? (
                    <Loader2 aria-hidden className="size-3.5 animate-spin text-emerald-600" />
                  ) : state === 'done' ? (
                    <Check aria-hidden className="size-3.5 text-emerald-600" />
                  ) : (
                    <AlertCircle aria-hidden className="size-3.5 text-danger-600" />
                  )}
                  {t(`assistant.tools.${name}`)} · {t(`assistant.toolStatus.${state}`)}
                </p>
              ))}
            </div>
          )}
          {notice && (
            <p className="rounded-2xl bg-ink-50 px-4 py-3 text-sm text-ink-600">
              {t(`assistant.notices.${notice}`)}
            </p>
          )}
          {error && (
            <p
              role="alert"
              className="flex items-start gap-2 rounded-2xl border border-copper-200 bg-copper-100 px-4 py-3 text-sm text-ink-900"
            >
              <AlertCircle aria-hidden className="mt-0.5 size-4 shrink-0" />
              {t(`assistant.errors.${errorKey}`)}
            </p>
          )}
          {upgrade && (
            <div className="rounded-2xl border border-emerald-200 bg-gradient-to-br from-emerald-50 to-white p-4">
              <p className="flex items-start gap-2 text-sm text-ink-800">
                <Lock aria-hidden className="mt-0.5 size-4 shrink-0 text-emerald-700" />
                {t('assistant.upgrade', {
                  plan: upgradeInfo.currentPlan?.name ?? status?.currentPlan.name ?? '',
                })}
              </p>
              {upgradeInfo.requiredTier && (
                <p className="mt-2 text-sm text-ink-700">
                  {t('assistant.requiredMode', {
                    mode: t(`assistant.modes.${upgradeInfo.requiredTier}`),
                  })}
                </p>
              )}
              <div className="mt-3 flex flex-wrap gap-2">
                <Link
                  to="/plans"
                  className="rounded-full bg-emerald-600 px-4 py-2 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700"
                >
                  {t('assistant.plans')}
                </Link>
                {canContinueFast && (
                  <button
                    className="rounded-full border border-ink-200 bg-white px-4 py-2 text-sm font-medium text-ink-800 hover:bg-ink-50"
                    onClick={() => {
                      setMode('fast');
                      setError(null);
                      setUpgradeInfo({});
                      editor.current?.focus();
                    }}
                  >
                    {t('assistant.continueFast')}
                  </button>
                )}
              </div>
            </div>
          )}
          {!loading && config?.enabled === false && (
            <p role="status" className="text-center text-sm text-ink-500">
              {t('assistant.disabled')}
            </p>
          )}
          {!loading && config?.enabled && !authenticated && !config.anonymousEnabled && (
            <div className="text-center">
              <Link
                className="inline-block rounded-full bg-emerald-600 px-5 py-2.5 text-sm font-semibold text-white shadow-sm hover:bg-emerald-700"
                to="/login"
                state={{ returnTo: '/assistant' }}
              >
                {t('assistant.signIn')}
              </Link>
            </div>
          )}
          <div ref={end} />
        </div>
      </div>
      {allowed && (
        <form className="px-4 pb-4 pt-2" onSubmit={(event) => void send(event)}>
          <div className="mx-auto w-full max-w-2xl">
            <div className="rounded-3xl border border-ink-200 bg-white p-2 shadow-sm transition-shadow focus-within:border-emerald-400 focus-within:shadow-md">
              {authenticated && (
                <div className="px-3 pt-2">
                  <label className="flex items-start gap-2 text-xs text-ink-600">
                    <input
                      type="checkbox"
                      checked={imageConsent}
                      disabled={busy || loading}
                      onChange={(event) => {
                        setImageConsent(event.target.checked);
                        if (!event.target.checked) clearPhoto();
                      }}
                    />
                    {t('assistant.photo.consent')}
                  </label>
                  {imageConsent && (
                    <div className="mt-2 flex items-center gap-3">
                      <label
                        className={`inline-flex cursor-pointer items-center gap-1.5 rounded-full border border-ink-200 px-3 py-1.5 text-xs font-medium text-ink-700 ${busy || loading ? 'pointer-events-none opacity-50' : 'hover:bg-ink-50'}`}
                      >
                        <ImagePlus aria-hidden className="size-4" />
                        {t('assistant.photo.attach')}
                        <input
                          ref={photoInput}
                          aria-label={t('assistant.photo.attach')}
                          type="file"
                          accept="image/jpeg,image/png,image/webp"
                          className="sr-only"
                          disabled={busy || loading}
                          onChange={(event) => choosePhoto(event.target.files?.[0])}
                        />
                      </label>
                      {readingPhoto && (
                        <span role="status" className="text-xs text-ink-500">
                          {t('assistant.photo.reading')}
                        </span>
                      )}
                      {photo && (
                        <div className="flex items-center gap-2">
                          <img
                            alt={t('assistant.photo.preview')}
                            src={`data:${photo.mediaType};base64,${photo.data}`}
                            className="size-12 rounded-lg object-cover"
                          />
                          <button
                            type="button"
                            aria-label={t('assistant.photo.remove')}
                            className="rounded-full p-1 text-ink-600 hover:bg-ink-100"
                            onClick={clearPhoto}
                          >
                            <X aria-hidden className="size-4" />
                          </button>
                        </div>
                      )}
                    </div>
                  )}
                </div>
              )}
              <label className="sr-only" htmlFor="assistant-input">
                {t('assistant.input')}
              </label>
              <textarea
                ref={editor}
                id="assistant-input"
                value={input}
                onChange={(event) => setInput(event.target.value)}
                maxLength={4000}
                rows={2}
                placeholder={t('assistant.input')}
                className="block max-h-48 w-full resize-none bg-transparent px-3 py-2 text-[15px] placeholder:text-ink-400 focus:outline-none"
                disabled={busy || loading}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    event.preventDefault();
                    void send();
                  }
                }}
              />
              <div className="flex items-center justify-between gap-2 px-1 pt-1">
                <div className="flex min-w-0 items-center gap-2">
                  <label className="sr-only" htmlFor="assistant-mode">
                    {t('assistant.mode')}
                  </label>
                  <div className="relative">
                    <select
                      id="assistant-mode"
                      value={mode}
                      disabled={busy}
                      className="h-8 cursor-pointer appearance-none rounded-full border border-ink-200 bg-ink-50 pl-3 pr-7 text-xs font-medium text-ink-800 hover:bg-ink-100 focus:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40 disabled:opacity-50"
                      onChange={(event) => {
                        const next = event.target.value as ChatMode;
                        setMode(next);
                        setError(lockedMode(next) ? 'CHAT_UPGRADE_REQUIRED' : null);
                        setUpgradeInfo(
                          lockedMode(next)
                            ? upgradeDetails({
                                currentPlan: status?.currentPlan,
                                requiredTier: next,
                              })
                            : {},
                        );
                      }}
                    >
                      {modes.map((value) => {
                        const locked = lockedMode(value);
                        return (
                          <option key={value} value={value} disabled={!authenticated && locked}>
                            {t(`assistant.modes.${value}`)}
                            {locked
                              ? ` 🔒 ${authenticated ? t('assistant.upgradeMode') : t('assistant.signIn')}`
                              : value !== 'auto' && status
                                ? ` · ${status.currentPlan.name}`
                                : ''}
                          </option>
                        );
                      })}
                    </select>
                    <ChevronDown
                      aria-hidden
                      className="pointer-events-none absolute right-2 top-1/2 size-3.5 -translate-y-1/2 text-ink-500"
                    />
                  </div>
                  {tier && (
                    <span className="hidden truncate text-xs text-ink-500 sm:inline">
                      {t(`assistant.modes.${tier}`)}
                    </span>
                  )}
                </div>
                {busy ? (
                  <button
                    type="button"
                    aria-label={t('assistant.stop')}
                    title={t('assistant.stop')}
                    className="flex size-9 shrink-0 items-center justify-center rounded-full bg-ink-900 text-white hover:bg-ink-700"
                    onClick={() => {
                      active.current?.abort();
                      setBusy(false);
                      setMessages((old) =>
                        old.map((row, index) =>
                          index === old.length - 1 && row.role === 'assistant'
                            ? { ...row, truncated: true }
                            : row,
                        ),
                      );
                    }}
                  >
                    <Square aria-hidden className="size-3.5 fill-current" />
                  </button>
                ) : (
                  <button
                    className="flex size-9 shrink-0 items-center justify-center rounded-full bg-emerald-600 text-white shadow-sm transition-colors hover:bg-emerald-700 disabled:bg-ink-200 disabled:text-ink-400 disabled:shadow-none"
                    type="submit"
                    aria-label={t('assistant.send')}
                    title={t('assistant.send')}
                    disabled={(!input.trim() && !photo) || loading || readingPhoto}
                  >
                    <ArrowUp aria-hidden className="size-4" />
                  </button>
                )}
              </div>
            </div>
            <p className="mt-2 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-[11px] text-ink-400">
              {status && (
                <span>
                  {t('assistant.credits', {
                    credits: status.creditsLeft.toLocaleString(i18n.language, {
                      maximumFractionDigits: 1,
                    }),
                    daily: status.dailyLeft,
                  })}
                </span>
              )}
              <span className="hidden sm:inline">{t('assistant.keyboard')}</span>
            </p>
          </div>
        </form>
      )}
    </div>
  );
}
