import { useEffect, useRef, useState, type FormEvent } from 'react';
import { Link } from 'react-router';
import { useTranslation } from 'react-i18next';
import { useAuthStore } from '../auth/auth.store';
import { FavoriteToggleButton } from '../components/catalog/FavoriteButton';
import { ChatText } from './ChatText';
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
} from './chat.api';
import { readChatEvents, type ChatEvent } from './sse';

const button =
  'rounded-lg border border-ink-200 px-3 py-2 text-sm font-semibold hover:bg-ink-100 disabled:cursor-not-allowed disabled:opacity-50';
const modes: ChatMode[] = ['auto', 'fast', 'balanced', 'strong'];
const toolNames = ['search_products', 'get_product', 'compare_products'];
interface ConversationPage {
  items: Conversation[];
  page: number;
  hasMore: boolean;
}

export function Assistant() {
  const identity = useAuthStore((state) => state.principal?.id ?? null);
  // A session owns all in-memory history and requests. An account change destroys the whole session.
  return <AssistantSession key={identity ?? 'anonymous'} authenticated={identity !== null} />;
}

function AssistantSession({ authenticated }: { authenticated: boolean }) {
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
  const [mode, setMode] = useState<ChatMode>(authenticated ? 'auto' : 'fast');
  const [busy, setBusy] = useState(false);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [tools, setTools] = useState<Record<string, string>>({});
  const [tier, setTier] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement>(null);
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
  useEffect(() => {
    end.current?.scrollIntoView?.({ block: 'nearest' });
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
    setError(null);
    setNotice(null);
    setTools({});
    setTier(null);
  }
  async function select(id: string) {
    const run = start();
    setBusy(false);
    setLoading(true);
    setMessages([]);
    setConversation(id);
    setError(null);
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
    const text = (prompt ?? input).trim();
    if (!text || text.length > 4000 || busy || loading || !allowed) return;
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
    setNotice(null);
    setTools({});
    setInput('');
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
        { id: crypto.randomUUID(), role: 'user', text, products: [] },
        { id: assistantId, role: 'assistant', text: '', products: [] },
      ]);
      const response = await chatFetch(
        authenticated
          ? `/conversations/${encodeURIComponent(id!)}/messages`
          : '/anonymous/messages',
        run.signal,
        authenticated ? { text, mode } : { text, mode: 'fast', history },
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
        if (name === 'products' && Array.isArray(data.items))
          update((row) => ({ ...row, products: (data.items as ProductCard[]).slice(0, 10) }));
        if (
          name === 'tool' &&
          typeof data.name === 'string' &&
          toolNames.includes(data.name) &&
          ['started', 'done', 'error'].includes(String(data.status))
        ) {
          setTools((old) => ({ ...old, [data.name as string]: String(data.status) }));
        }
        if (name === 'notice' && typeof data.code === 'string') {
          if (data.code === 'reset_text') update((row) => ({ ...row, text: '', products: [] }));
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
          update((row) => ({ ...row, truncated: Boolean(row.text) }));
        }
        if (name === 'done') terminal = true;
      };
      await readChatEvents(response.body, receive, run.signal);
      if (!terminal && !run.signal.aborted) throw new ChatApiError('CHAT_FAILED');
      if (authenticated && !run.signal.aborted) await list(run.signal).catch(() => undefined);
    } catch (failure) {
      if (!run.signal.aborted) {
        setError(failure instanceof ChatApiError ? failure.code : 'CHAT_FAILED');
        update((row) => ({ ...row, truncated: Boolean(row.text) }));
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
    ].includes(error)
      ? error
      : 'CHAT_FAILED';
  const upgrade =
    error === 'CHAT_UPGRADE_REQUIRED' ||
    error === 'CHAT_CREDITS_EXHAUSTED' ||
    (authenticated && status?.enabled === false);
  return (
    <div className="flex h-full min-h-0 flex-col bg-ink-50">
      <div className="border-b border-ink-200 px-4 py-3">
        <div className="flex items-center justify-between gap-2">
          <span className="text-xs text-ink-500">{t('assistant.subtitle')}</span>
          <button className={button} onClick={reset}>
            {t('assistant.new')}
          </button>
        </div>
        {authenticated && (
          <details className="mt-3 text-sm">
            <summary className="cursor-pointer font-semibold">{t('assistant.history')}</summary>
            <ul className="mt-2 max-h-48 space-y-1 overflow-auto">
              {conversations.map((row) => (
                <li key={row.id} className="flex items-center gap-1">
                  <button
                    aria-current={row.id === conversation ? 'true' : undefined}
                    className="min-w-0 flex-1 truncate rounded px-2 py-2 text-left hover:bg-ink-100"
                    onClick={() => void select(row.id)}
                  >
                    {row.title || t('assistant.untitled')}
                  </button>
                  <button
                    disabled={busy}
                    className={button}
                    aria-label={t('assistant.deleteTitle', {
                      title: row.title || t('assistant.untitled'),
                    })}
                    onClick={() => void remove(row.id)}
                  >
                    {t('assistant.delete')}
                  </button>
                </li>
              ))}
            </ul>
            {!conversations.length && (
              <p className="p-2 text-ink-500">{t('assistant.noHistory')}</p>
            )}
            {hasMore && (
              <button
                disabled={busy || loading}
                className={button}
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
          </details>
        )}
      </div>
      <div
        className="flex-1 space-y-4 overflow-y-auto p-4"
        role="log"
        aria-live="polite"
        aria-label={t('assistant.messages')}
        aria-busy={busy}
      >
        {loading && <p role="status">{t('assistant.loading')}</p>}
        {!loading && !messages.length && (
          <div className="py-7">
            <h2 className="text-xl font-semibold">{t('assistant.welcome')}</h2>
            <p className="mt-2 text-sm text-ink-500">{t('assistant.intro')}</p>
            {allowed && (
              <div className="mt-5 space-y-2">
                {['chairs', 'compare', 'budget'].map((key) => (
                  <button
                    key={key}
                    className={`${button} block w-full text-left`}
                    onClick={() => void send(undefined, t(`assistant.prompts.${key}`))}
                  >
                    {t(`assistant.prompts.${key}`)}
                  </button>
                ))}
              </div>
            )}
          </div>
        )}
        {messages.map((row) => (
          <article
            key={row.id}
            className={`rounded-xl p-3 ${row.role === 'user' ? 'ml-6 bg-emerald-100' : 'mr-2 border border-ink-200 bg-white'}`}
          >
            <p className="mb-2 text-xs font-semibold text-ink-500">
              {t(row.role === 'user' ? 'assistant.you' : 'assistant.title')}
            </p>
            <ChatText text={row.text} products={row.products} />
            {row.truncated && <p className="mt-2 text-xs text-ink-500">{t('assistant.partial')}</p>}
            <div className="space-y-2">
              {row.products.map((product) => (
                <div
                  key={product.id}
                  className="mt-3 flex gap-3 rounded-lg border border-ink-200 p-2"
                >
                  {product.image && /^(https?:\/\/|\/[^/])/.test(product.image) && (
                    <img
                      alt=""
                      src={product.image}
                      loading="lazy"
                      className="size-16 rounded object-cover"
                    />
                  )}
                  <div className="min-w-0 flex-1">
                    <Link
                      className="font-semibold text-emerald-700 underline"
                      to={`/p/${encodeURIComponent(product.slug)}`}
                    >
                      {product.name}
                    </Link>
                    <p className="text-xs text-ink-500">{product.vendor}</p>
                    <p className="text-sm">
                      {product.price === null
                        ? t('assistant.priceUnavailable')
                        : `${product.price} ${product.currency}`}
                    </p>
                    <Link
                      className="text-xs underline"
                      to={`/p/${encodeURIComponent(product.slug)}`}
                    >
                      {t('assistant.viewProduct')}
                    </Link>
                  </div>
                  {authenticated && <FavoriteToggleButton productId={product.id} />}
                </div>
              ))}
            </div>
          </article>
        ))}
        {busy && (
          <p role="status" className="text-sm text-ink-500">
            {t('assistant.thinking')}
          </p>
        )}
        {Object.entries(tools).map(([name, state]) => (
          <p key={name} className="rounded-full bg-ink-100 px-3 py-1 text-xs" role="status">
            {t(`assistant.tools.${name}`)} · {t(`assistant.toolStatus.${state}`)}
          </p>
        ))}
        {notice && <p className="text-sm text-ink-500">{t(`assistant.notices.${notice}`)}</p>}
        {error && (
          <p role="alert" className="rounded-lg bg-copper-100 p-3 text-sm">
            {t(`assistant.errors.${errorKey}`)}
          </p>
        )}
        {upgrade && (
          <div className="space-y-2 rounded-xl border border-emerald-200 bg-emerald-50 p-4">
            <p className="text-sm">
              {t('assistant.upgrade', { plan: status?.currentPlan.name ?? '' })}
            </p>
            <div className="flex flex-wrap gap-2">
              <Link to="/plans" className={button}>
                {t('assistant.plans')}
              </Link>
              {status?.enabled && status.tiers.includes('fast') && (
                <button
                  className={button}
                  onClick={() => {
                    setMode('fast');
                    setError(null);
                    editor.current?.focus();
                  }}
                >
                  {t('assistant.continueFast')}
                </button>
              )}
            </div>
          </div>
        )}
        {!loading && config?.enabled === false && <p role="status">{t('assistant.disabled')}</p>}
        {!loading && config?.enabled && !authenticated && !config.anonymousEnabled && (
          <Link className={`${button} inline-block`} to="/login" state={{ returnTo: '/assistant' }}>
            {t('assistant.signIn')}
          </Link>
        )}
        <div ref={end} />
      </div>
      {allowed && (
        <form
          className="space-y-3 border-t border-ink-200 bg-white p-4"
          onSubmit={(event) => void send(event)}
        >
          <div className="flex flex-wrap items-center gap-2">
            <label className="text-xs font-semibold" htmlFor="assistant-mode">
              {t('assistant.mode')}
            </label>
            <select
              id="assistant-mode"
              value={mode}
              disabled={busy}
              className="min-w-0 rounded-lg border border-ink-200 p-2 text-sm"
              onChange={(event) => setMode(event.target.value as ChatMode)}
            >
              {modes.map((value) => {
                const locked =
                  value === 'strong' ||
                  (!authenticated
                    ? value !== 'fast'
                    : value !== 'auto' && !status?.tiers.includes(value));
                return (
                  <option key={value} value={value} disabled={locked}>
                    {t(`assistant.modes.${value}`)}
                    {locked
                      ? ` 🔒 ${value === 'strong' ? t('assistant.soon') : (status?.currentPlan.name ?? t('assistant.signIn'))}`
                      : ''}
                  </option>
                );
              })}
            </select>
            {tier && <span className="text-xs text-ink-500">{t(`assistant.modes.${tier}`)}</span>}
          </div>
          {status && (
            <p className="text-xs text-ink-500">
              {t('assistant.credits', {
                credits: status.creditsLeft.toLocaleString(i18n.language, {
                  maximumFractionDigits: 1,
                }),
                daily: status.dailyLeft,
              })}
            </p>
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
            className="w-full resize-none rounded-xl border border-ink-200 p-3 text-sm focus:border-emerald-500 focus:outline-none"
            disabled={busy || loading}
            onKeyDown={(event) => {
              if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                event.preventDefault();
                void send();
              }
            }}
          />
          <div className="flex items-center justify-between gap-2">
            <span className="text-xs text-ink-500">{t('assistant.keyboard')}</span>
            {busy ? (
              <button
                type="button"
                className={button}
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
                {t('assistant.stop')}
              </button>
            ) : (
              <button
                className={`${button} bg-emerald-600 text-white hover:bg-emerald-700`}
                type="submit"
                disabled={!input.trim() || loading}
              >
                {t('assistant.send')}
              </button>
            )}
          </div>
        </form>
      )}
    </div>
  );
}
