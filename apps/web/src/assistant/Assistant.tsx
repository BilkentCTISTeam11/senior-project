import { useEffect, useRef, useState, type FormEvent, type ReactNode } from 'react';
import { planCreditCost } from '@keyif/api-client';
import {
  AlertCircle,
  ArrowDown,
  ArrowUp,
  ArrowUpRight,
  ChevronDown,
  History,
  ImagePlus,
  Info,
  X,
  Lock,
  Plus,
  Square,
  Trash2,
} from 'lucide-react';
import { Link } from 'react-router';
import { z } from 'zod';
import { useTranslation } from 'react-i18next';
import { usePlanCatalogue } from '../auth/auth.api';
import { useAuthStore } from '../auth/auth.store';
import { DisplayOnlyBadge } from '../components/catalog/DisplayOnlyBadge';
import { FavoriteIconButton } from '../components/catalog/FavoriteButton';
import { DesignCards, parsePlacement, parseFit, parseBudget } from './DesignCards';
import { CommerceCards, parseInquiry, parseModular } from './CommerceCards';
import { ChatText } from './ChatText';
import { readChatResume, writeChatResume } from './chatResume';
import { StoreMiniMap } from './StoreMiniMap';
import { MascotAvatar, MascotWelcome } from './Mascot';
import { SkeletonBar, SkeletonLines } from './Skeleton';
import { CHAT_TOOL_NAMES, toolLabel, toolStatusLabel } from './toolLabels';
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
import { ctaPrimary, ctaSecondary, ctaText, safeImage } from './styles';
import { DictationControl } from './DictationControl';
import { useDictation } from './useDictation';
import { saveOpenDesignBeforeChat } from './saveBeforeChat';
import { buildInteractionContext, cardMoveOf, markProposed } from '../editor/ai-panel/interactionLog';
import { cardKey, useAiPanelStore } from '../editor/ai-panel/ai-panel.store';
import { readDraft, writeDraft } from './draftMemory';
import { alternativesEnabled } from '../editor/alternatives/alternatives.api';
import { DesignAlternativesPanel } from '../editor/alternatives/DesignAlternativesPanel';
import { layoutAlternativesRequestSchema } from '../editor/alternatives/alternatives.types';

const upgradeDetailsSchema = z.object({
  currentPlan: z
    .object({
      id: z.string().min(1).max(128),
      code: z.string().min(1).max(128),
      name: z.string().min(1).max(200),
    })
    .strict()
    .optional(),
  // S6: MODE_NOT_IN_PLAN names the chosen mode, which may be auto on a plan without it.
  requiredTier: z.enum(['auto', 'fast', 'balanced', 'strong']).optional(),
});
type UpgradeDetails = z.infer<typeof upgradeDetailsSchema>;
function upgradeDetails(data: unknown): UpgradeDetails {
  const parsed = upgradeDetailsSchema.safeParse(data);
  return parsed.success ? parsed.data : {};
}

function alternativesRequestFor(value: unknown, designId?: string): ChatMessage['layoutAlternativesRequest'] {
  if (!designId || !alternativesEnabled()) return undefined;
  const request = layoutAlternativesRequestSchema.safeParse(value);
  return request.success && request.data.designId === designId ? request.data : undefined;
}
const modes: ChatMode[] = ['auto', 'fast', 'balanced', 'strong'];
const chatModesFor = (status: ChatStatus | null): ChatMode[] => {
  if (!status) return [];
  const allowed = status.modes ?? ['auto' as const, ...status.tiers];
  return modes.filter((mode) => allowed.includes(mode) && (mode !== 'auto' || status.tiers.length > 0));
};
const toolNames: readonly string[] = CHAT_TOOL_NAMES;
const retryableErrors = new Set(['CHAT_FAILED', 'CHAT_TIMEOUT', 'CHAT_RATE_LIMITED', 'CHAT_BUSY']);
interface ConversationPage {
  items: Conversation[];
  page: number;
  hasMore: boolean;
}

/** Optional editor chrome; conversation, streaming, history and photos remain owned by this session. */
export interface AssistantPanel {
  view: 'home' | 'chat';
  active?: boolean;
  home: (controls: { sendPrompt: (prompt: string) => void; focusComposer: () => void; disabled: boolean }) => ReactNode;
  /** Extra entries of the composer's + menu; without them the photo control is a plain button (browse dialog). */
  actions?: ReactNode;
  onChat: () => void;
  onHome?: () => void;
  /** Full-page surface: wider reading column, colour haze behind bubbles and no composer autofocus on arrival. From md up the
   *  toolbar becomes the left column (`aside` above History and New chat) and the chat fills the rest; phones keep a one-line toolbar. */
  fullPage?: boolean;
  /** Full page only: branding shown above the toolbar buttons in the left column (md and up). */
  aside?: ReactNode;
}

function AssistantHomeContent({ renderHome, onSendPrompt, onFocusComposer, disabled }: {
  renderHome: AssistantPanel['home'];
  onSendPrompt: (prompt: string) => void;
  onFocusComposer: () => void;
  disabled: boolean;
}) {
  return <>{renderHome({ sendPrompt: onSendPrompt, focusComposer: onFocusComposer, disabled })}</>;
}

export function Assistant({
  designId,
  onPlacementConfirmed,
  panel,
}: { designId?: string; onPlacementConfirmed?: () => void; panel?: AssistantPanel } = {}) {
  const identity = useAuthStore((state) => state.principal?.id ?? null);
  // A session owns all in-memory history and requests. An account change destroys the whole session.
  return (
    <AssistantSession
      key={`${identity ?? 'anonymous'}:${designId ?? ''}`}
      authenticated={identity !== null}
      userId={identity}
      designId={designId}
      onPlacementConfirmed={onPlacementConfirmed}
      panel={panel}
    />
  );
}

function AssistantSession({
  authenticated,
  userId,
  designId,
  onPlacementConfirmed,
  panel,
}: {
  authenticated: boolean;
  userId: string | null;
  designId?: string;
  onPlacementConfirmed?: () => void;
  panel?: AssistantPanel;
}) {
  const { t, i18n } = useTranslation();
  const [config, setConfig] = useState<{ enabled: boolean; anonymousEnabled: boolean } | null>(
    null,
  );
  const [status, setStatus] = useState<ChatStatus | null>(null);
  const catalogue = usePlanCatalogue().data;
  const accountModes = chatModesFor(status);
  const jobModes = catalogue ? catalogue.jobModes.chat_message ?? [] : modes;
  const selectionScope = status ? `${status.currentPlan.id}:${accountModes.join(',')}` : '';
  const lockedMode = (value: ChatMode) => !authenticated
    ? value !== 'fast'
    : !accountModes.includes(value) || !jobModes.includes(value);
  const [selection, setSelection] = useState<{ mode: ChatMode; scope: string } | null>(null);
  const defaultMode = catalogue?.defaultMode ?? 'auto';
  const mode = !authenticated ? 'fast' : selection?.scope === selectionScope && jobModes.includes(selection.mode)
    ? selection.mode
    : [defaultMode, ...modes].find((value) => !lockedMode(value)) ?? defaultMode;
  const setMode = (value: ChatMode) => setSelection({ mode: value, scope: selectionScope });
  const [conversations, setConversations] = useState<Conversation[]>([]);
  const [page, setPage] = useState(1);
  const [hasMore, setHasMore] = useState(false);
  const [conversation, setConversation] = useState<string | null>(null);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [input, setInput] = useState(() => readDraft(userId, designId));
  // R35-G5: the unsent draft outlives the panel (Escape, FAB); memory only, per user and design.
  useEffect(() => { writeDraft(userId, designId, input); }, [userId, designId, input]);
  const [dictationLanguage, setDictationLanguage] = useState(() => i18n.language.startsWith('tr') ? 'tr-TR' : 'en-US');
  const [imageConsent, setImageConsent] = useState(false);
  const [photoOpen, setPhotoOpen] = useState(false);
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
      reportError('IMAGE_INVALID');
      return;
    }
    if (!file.size || file.size > 4 * 1024 * 1024) {
      reportError('IMAGE_TOO_LARGE');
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
      else reportError('IMAGE_INVALID');
      setReadingPhoto(false);
      photoReader.current = null;
    };
    reader.onerror = () => {
      if (generation !== photoGeneration.current) return;
      reportError('IMAGE_INVALID');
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
  const [busy, setBusy] = useState(false);
  const [stopped, setStopped] = useState(false);
  const [stoppedMessageId, setStoppedMessageId] = useState<string | null>(null);
  const [resend, setResend] = useState<{ text: string; code: string | null } | null>(null);
  /** R-091: the last message with its request key and what it was sent with; a retry reuses the key only for the same request. */
  const lastSend = useRef<{ text: string; mode: ChatMode; designId?: string; conversation: string | null; requestKey: string } | null>(null);
  const turnRow = useRef<string | null>(null);
  const currentMessages = useRef(messages);
  useEffect(() => { currentMessages.current = messages; }, [messages]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  function reportError(code: string) {
    setResend(null);
    setError(code);
  }
  useEffect(() => {
    // Clear retry context when its banner is dismissed, as required by AP-01a.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (error === null) setResend((previous) => previous?.code ? null : previous);
  }, [error]);
  const [upgradeInfo, setUpgradeInfo] = useState<UpgradeDetails>({});
  const [notice, setNotice] = useState<string | null>(null);
  const [tools, setTools] = useState<Record<string, string>>({});
  const [tier, setTier] = useState<string | null>(null);
  const active = useRef<AbortController | null>(null);
  const end = useRef<HTMLDivElement>(null);
  const log = useRef<HTMLDivElement>(null);
  const historyBox = useRef<HTMLDetailsElement>(null);
  const actionsBox = useRef<HTMLDetailsElement>(null);
  const historySummary = useRef<HTMLElement>(null);
  // Follow the stream only while the reader is near the bottom; a new question scrolls itself to the top instead.
  const stuck = useRef(true);
  const scrollToQuestion = useRef(false);
  const [showJump, setShowJump] = useState(false);
  // R35-G1: a room-design card that arrived while the user had scrolled away is announced on the jump button instead of being missed.
  const [newCard, setNewCard] = useState(false);
  const userScrolled = useRef(false);
  const seenCard = useRef<string | null>(null);
  const discardNote = useAiPanelStore((state) => state.discardNote);
  const editor = useRef<HTMLTextAreaElement>(null);
  useEffect(() => {
    if (panel?.view === 'chat' && panel.active !== false && !panel.fullPage) editor.current?.focus();
  }, [panel?.view, panel?.active, panel?.fullPage]);
  const focusComposer = () => { panel?.onChat(); editor.current?.focus(); };
  const list = async (signal: AbortSignal, next = 1, append = false) => {
    const data = await chatJson<ConversationPage>(`/conversations?page=${next}`, signal);
    if (signal.aborted) return;
    setConversations((old) => (append ? [...old, ...data.items] : data.items));
    setPage(data.page);
    setHasMore(data.hasMore);
  };
  function rememberConversation(id: string | null) {
    setConversation(id);
    if (userId) writeChatResume(userId, designId, { conversationId: id });
  }
  async function loadConversation(id: string, signal: AbortSignal, activate = true) {
    try {
      const data = await chatJson<{ messages: ChatMessage[] }>(`/conversations/${encodeURIComponent(id)}`, signal);
      if (signal.aborted) return;
      rememberConversation(id);
      setMessages(data.messages.map((row) => {
        if (!row.layoutAlternativesRequest) return row;
        const request = row.role === 'assistant' ? alternativesRequestFor(row.layoutAlternativesRequest, designId) : undefined;
        return { ...row, layoutAlternativesRequest: request?.requestId === row.id ? request : undefined };
      }));
      if (activate) panel?.onChat();
    } catch (failure) {
      if (signal.aborted) return;
      if (failure instanceof ChatApiError && failure.code === 'NOT_FOUND') {
        rememberConversation(null);
        setMessages([]);
        panel?.onHome?.();
        return;
      }
      throw failure;
    }
  }
  useEffect(() => {
    const init = new AbortController();
    active.current = init;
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
          const saved = userId ? readChatResume(userId, designId).conversationId : null;
          if (saved) await loadConversation(saved, init.signal, false);
        }
      } catch (failure) {
        if (!init.signal.aborted)
          reportError(failure instanceof ChatApiError ? failure.code : 'CHAT_FAILED');
      } finally {
        if (!init.signal.aborted) setLoading(false);
      }
    })();
    return () => {
      init.abort();
      active.current?.abort();
    };
    // Identity/design changes remount AssistantSession; callbacks are read once for this session.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [authenticated]);
  // Scroll only the message log: scrollIntoView would also scroll the page (and every scrolling ancestor), which pushed
  // the full-page assistant up and out of view while an answer streamed.
  useEffect(() => {
    const box = log.current;
    if (!box) return;
    if (scrollToQuestion.current) {
      scrollToQuestion.current = false;
      const questions = box.querySelectorAll('[data-role="user"]');
      const question = questions[questions.length - 1];
      if (question) {
        box.scrollTop +=
          question.getBoundingClientRect().top - box.getBoundingClientRect().top - 16;
        stuck.current = false;
      }
    } else if (stuck.current) box.scrollTop = box.scrollHeight;
    setShowJump(!stuck.current && box.scrollHeight - box.scrollTop - box.clientHeight > 120);
  }, [messages, tools]);
  // R35-G1: when the assistant's turn ends with a card (budget, credit cost, action), reveal it whole; if the user scrolled
  // up meanwhile, leave the position alone and announce the card on the "En yeniye git" button.
  useEffect(() => {
    const box = log.current;
    if (!box || busy) return;
    const cards = box.querySelectorAll<HTMLElement>('[data-chat-card]');
    const card = cards[cards.length - 1];
    const id = card?.closest('article')?.getAttribute('data-message-id') ?? null;
    if (!card || !id || id === seenCard.current) return;
    seenCard.current = id;
    if (userScrolled.current) {
      setNewCard(true);
      setShowJump(true);
      return;
    }
    const view = box.getBoundingClientRect();
    const rect = card.getBoundingClientRect();
    const overflow = rect.bottom + 12 - view.bottom;
    // Bottom-aligned: the action, budget and credit lines sit at the card's end and must be in view even when the card is taller than the log.
    if (overflow > 0) box.scrollTop += overflow;
    setShowJump(box.scrollHeight - box.scrollTop - box.clientHeight > 120);
  }, [messages, busy]);
  useEffect(() => {
    const box = log.current;
    if (!box || discardNote === null) return;
    box.scrollTop = box.scrollHeight;
    stuck.current = true;
  }, [discardNote]);
  useEffect(() => {
    // The history popover is a plain details element: close it on a press outside, like a menu.
    const close = (event: PointerEvent) => {
      const box = historyBox.current;
      if (box?.open && event.target instanceof Node && !box.contains(event.target)) box.open = false;
      const actions = actionsBox.current;
      if (actions?.open && event.target instanceof Node && !actions.contains(event.target)) actions.open = false;
    };
    document.addEventListener('pointerdown', close);
    return () => document.removeEventListener('pointerdown', close);
  }, []);

  function start() {
    active.current?.abort();
    const next = new AbortController();
    active.current = next;
    return next;
  }
  function reset() {
    setStopped(false);
    setResend(null);
    lastSend.current = null;
    turnRow.current = null;
    dictation.cancel();
    panel?.onHome?.();
    active.current?.abort();
    stuck.current = true;
    setPhotoOpen(false);
    setBusy(false);
    setLoading(false);
    rememberConversation(null);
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
    setStopped(false);
    setResend(null);
    lastSend.current = null;
    turnRow.current = null;
    dictation.cancel();
    panel?.onChat();
    stuck.current = true;
    setPhotoOpen(false);
    clearPhoto();
    setImageConsent(false);
    const run = start();
    setBusy(false);
    setLoading(true);
    setMessages([]);
    setError(null);
    setUpgradeInfo({});
    setNotice(null);
    setTools({});
    setTier(null);
    try {
      await loadConversation(id, run.signal);
    } catch (failure) {
      if (!run.signal.aborted)
        reportError(failure instanceof ChatApiError ? failure.code : 'CHAT_FAILED');
    } finally {
      if (!run.signal.aborted) setLoading(false);
    }
  }
  async function remove(id: string) {
    dictation.cancel();
    const run = start();
    setBusy(false);
    setLoading(false);
    if (id === conversation) {
      setStopped(false);
      setResend(null);
      lastSend.current = null;
      turnRow.current = null;
      rememberConversation(null);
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
        reportError(failure instanceof ChatApiError ? failure.code : 'CHAT_FAILED');
    }
  }
  const allowed = config?.enabled && (authenticated ? status?.enabled : config.anonymousEnabled);
  const dictationEnabled = !!allowed && !busy && !loading && !readingPhoto && panel?.active !== false && input.length < 4000;
  const dictation = useDictation({
    enabled: dictationEnabled, language: dictationLanguage,
    onText: (text) => setInput((draft) => `${draft}${draft && !/\s$/.test(draft) ? ' ' : ''}${text}`.slice(0, 4000)),
  });
  async function send(event?: FormEvent, prompt?: string, retry = false) {
    event?.preventDefault();
    const attachedPhoto = !retry && authenticated && imageConsent ? photo : null;
    const text = (prompt ?? input).trim() || (attachedPhoto ? t('assistant.photo.prompt') : '');
    if (!text || text.length > 4000 || busy || loading || readingPhoto || !allowed) return;
    setStopped(false);
    setResend(null);
    panel?.onChat();
    if (authenticated && lockedMode(mode)) {
      setError('CHAT_UPGRADE_REQUIRED');
      setUpgradeInfo(upgradeDetails({ currentPlan: status?.currentPlan, requiredTier: mode }));
      return;
    }
    dictation.cancel();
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
    // Only the error "Tekrar dene" (it carries the code) reuses the key; a resend after Stop is a new paid turn.
    const previous = retry && resend?.code ? lastSend.current : null;
    const sent = {
      text, mode, designId, conversation,
      requestKey: previous && previous.mode === mode && previous.designId === designId && previous.conversation === conversation
        ? previous.requestKey : crypto.randomUUID(),
    };
    lastSend.current = attachedPhoto ? null : sent;
    turnRow.current = assistantId;
    setBusy(true);
    setError(null);
    setUpgradeInfo({});
    setNotice(null);
    setTools({});
    let terminal = false;
    let layoutAlternativesRequest: ChatMessage['layoutAlternativesRequest'];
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
        if (!refreshed.enabled || !chatModesFor(refreshed).includes(mode)) {
          reportError('CHAT_UPGRADE_REQUIRED');
          setUpgradeInfo(upgradeDetails({ currentPlan: refreshed.currentPlan, requiredTier: mode }));
          return;
        }
      }
      let id = conversation;
      if (authenticated && !id) {
        const created = await chatJson<{ id: string }>('/conversations', run.signal, {});
        if (run.signal.aborted) return;
        id = created.id;
        rememberConversation(id);
        sent.conversation = id;
      }
      if (run.signal.aborted) return;
      // The tools read the saved design: save what the editor still holds unsaved (a card just applied) before the message goes out.
      if (authenticated) await saveOpenDesignBeforeChat(designId);
      if (run.signal.aborted) return;
      if (!retry) {
        setInput('');
        clearPhoto();
      }
      scrollToQuestion.current = true;
      userScrolled.current = false;
      setNewCard(false);
      useAiPanelStore.getState().clearDiscardNote();
      setMessages((old) => [
        ...old,
        {
          id: crypto.randomUUID(),
          fresh: true,
          role: 'user',
          text: attachedPhoto ? `${text}\n${t('assistant.photo.placeholder')}` : text,
          products: [],
        },
        { id: assistantId, role: 'assistant', text: '', products: [], fresh: true },
      ]);
      const interaction = authenticated ? buildInteractionContext(designId) : undefined;
      const response = await chatFetch(
        authenticated
          ? `/conversations/${encodeURIComponent(id!)}/messages`
          : '/anonymous/messages',
        run.signal,
        authenticated
          ? {
              text,
              mode,
              requestKey: sent.requestKey,
              ...(designId ? { designId } : {}),
              // S1.3: read now, after the save above: the version that holds the applied moves, the selection and the last 5 move operations.
              ...(interaction ? { interaction } : {}),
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
          // S1.3: a targeted move the chat just showed is "proposed" until the user acts on it (never applied by being shown).
          const move = placement?.kind === 'rearrange' ? cardMoveOf(placement) : null;
          if (move) markProposed(cardKey(assistantId), move);
        }
        if (name === 'layout_alternatives_request' && authenticated)
          layoutAlternativesRequest = alternativesRequestFor(data, designId);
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
          if (data.code === 'reset_text') {
            layoutAlternativesRequest = undefined;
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
          } else if (['tier_capped', 'budget_capped', 'refusal', 'max_tokens'].includes(data.code))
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
          turnRow.current = null;
          // S6: an explicit mode outside the plan (MODE_NOT_IN_PLAN) is the same upgrade card as before.
          const code = typeof data.code === 'string' ? (data.code === 'MODE_NOT_IN_PLAN' ? 'CHAT_UPGRADE_REQUIRED' : data.code) : 'CHAT_FAILED';
          setError(code);
          setResend(lastSend.current && retryableErrors.has(code) ? { text: lastSend.current.text, code } : null);
          setUpgradeInfo(upgradeDetails(data));
          update((row) => ({
            ...row,
            truncated: Boolean(row.text),
            inquiries: undefined,
            modular: undefined,
          }));
        }
        if (name === 'done') {
          terminal = true;
          const request = layoutAlternativesRequest;
          if (request?.requestId === data.messageId) update((row) => ({ ...row, layoutAlternativesRequest: request }));
          // Transport may stay open after done; Stop must not interrupt a completed turn.
          turnRow.current = null;
        }
      };
      await readChatEvents(response.body, receive, run.signal);
      if (!terminal && !run.signal.aborted) throw new ChatApiError('CHAT_FAILED');
      if (!run.signal.aborted) {
        setBusy(false);
        setTools({});
      }
      if (authenticated && !run.signal.aborted) await list(run.signal).catch(() => undefined);
    } catch (failure) {
      if (!run.signal.aborted) {
        const code = failure instanceof ChatApiError ? failure.code : 'CHAT_FAILED';
        setError(code);
        setResend(lastSend.current && retryableErrors.has(code) ? { text: lastSend.current.text, code } : null);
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
        const focused = document.activeElement;
        if (!focused || focused === document.body || editor.current?.form?.contains(focused)) editor.current?.focus();
      }
    }
  }
  const errorKey =
    error &&
    [
      'CHAT_UPGRADE_REQUIRED',
      'CREDITS_EXHAUSTED',
      'CHAT_TURN_LIMIT',
      'CHAT_DAILY_LIMIT',
      'CHAT_TOO_LONG',
      'AI_NOT_CONFIGURED',
      'AI_BUDGET_EXCEEDED',
      'CHAT_FAILED',
      'CHAT_BUSY',
      'CHAT_RATE_LIMITED',
      'CHAT_TIMEOUT',
      'AI_IDEMPOTENCY_CONFLICT',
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
    error === 'CREDITS_EXHAUSTED' ||
    (authenticated && status?.enabled === false);
  // The upgrade card already says what the banner would say, so those two codes get only the card.
  const showBanner = Boolean(error) && error !== 'CHAT_UPGRADE_REQUIRED' && error !== 'CREDITS_EXHAUSTED';
  const recoverable =
    errorKey === 'CHAT_DAILY_LIMIT' ||
    errorKey === 'AI_RATE_LIMITED' ||
    errorKey === 'CHAT_TOO_LONG' ||
    String(errorKey).startsWith('IMAGE');
  const canContinueFast =
    authenticated &&
    status?.enabled &&
    !lockedMode('fast') &&
    status.creditsLeft > 0 &&
    status.dailyLeft > 0 &&
    (!upgradeInfo.currentPlan || upgradeInfo.currentPlan.id === status.currentPlan.id) &&
    error !== 'CREDITS_EXHAUSTED' &&
    error !== 'CHAT_DAILY_LIMIT';
  const lastRow = messages[messages.length - 1];
  const streaming = busy && lastRow?.role === 'assistant' && lastRow.text !== '';
  const photoVisible = photoOpen || imageConsent || photo !== null;
  const togglePhotoOptions = () => {
    if (photoVisible) {
      clearPhoto();
      setImageConsent(false);
      setPhotoOpen(false);
    } else setPhotoOpen(true);
  };
  const modeLocked = lockedMode(mode);
  const creditCost = authenticated && catalogue && !modeLocked ? planCreditCost(catalogue, 'chat_message', mode) : null;
  const column = panel?.fullPage ? 'max-w-3xl' : 'max-w-2xl';
  const labelHidden = panel ? 'sr-only' : 'max-sm:sr-only';
  const focusRing =
    'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500';
  // Full-page buttons: 40 px content-sized rounded-xl on desktop, 44 px icon-only squares on phones.
  const pageButton = 'inline-flex cursor-pointer list-none items-center justify-center gap-2 whitespace-nowrap rounded-full text-sm font-semibold max-md:size-11 md:h-10 md:px-4';
  const HeaderElement = panel ? 'div' : 'header';
  // Compact pill buttons of the Renoda AI panel toolbar: 44 px touch target, same radius language as the panel header.
  const panelPill =
    'inline-flex min-h-11 cursor-pointer list-none items-center justify-center gap-2 whitespace-nowrap rounded-full border px-4 text-sm font-semibold transition-colors';
  return (
    <div className={`flex h-full min-h-0 flex-col ${panel ? '' : 'bg-white'} ${panel?.fullPage ? 'md:grid md:grid-cols-[18rem_minmax(0,1fr)] md:grid-rows-[minmax(0,1fr)_auto] lg:grid-cols-[20rem_minmax(0,1fr)]' : ''}`}>
      <HeaderElement role={panel ? 'toolbar' : undefined} aria-label={panel ? t('assistant.title') : undefined} className={`flex shrink-0 items-center gap-3 px-4 ${panel ? `ai-panel-toolbar h-16 ${panel.fullPage ? 'max-md:h-14 md:col-start-1 md:row-span-2 md:row-start-1 md:h-auto md:flex-col md:items-stretch md:gap-0 md:self-start md:px-8 md:pb-6 md:pt-12 lg:px-10' : ''}` : 'h-14 border-b border-ink-100'}`}>
        {panel?.fullPage && <>
          <MascotAvatar size={32} className="md:hidden" />
          <p aria-hidden className="text-base font-semibold text-ink-950 md:hidden">{t('assistant.title')}</p>
          {panel.aside && <div aria-hidden className="hidden md:block">{panel.aside}</div>}
        </>}
        {!panel && <>
        <MascotAvatar size={32} />
        <div className="flex min-w-0 flex-col">
          <p className="text-base font-semibold leading-tight text-ink-950">
            {t('assistant.title')}
          </p>
          <p className="truncate text-xs text-ink-500 max-sm:hidden">{t('assistant.subtitle')}</p>
        </div>
        </>}
        <div className={`flex items-center ${panel ? `gap-2 ${panel.fullPage ? 'max-md:ml-auto md:mt-6' : ''}` : 'ml-auto gap-1'}`}>
          {authenticated && (
            <details
              ref={historyBox}
              className="group relative"
              onKeyDown={(event) => {
                if (event.key === 'Escape' && historyBox.current?.open) {
                  // The popover closes first; the dialog keeps its own Escape for the next press.
                  event.preventDefault();
                  event.stopPropagation();
                  historyBox.current.open = false;
                  historySummary.current?.focus();
                }
              }}
            >
              <summary
                ref={historySummary}
                className={panel
                  ? panel.fullPage
                    ? `${pageButton} ai-glass-btn [&::-webkit-details-marker]:hidden ${focusRing}`
                    : `${panelPill} border-ink-200 bg-white text-ink-900 shadow-xs hover:border-ink-300 hover:bg-ink-50 group-open:border-ink-300 group-open:bg-ink-100 [&::-webkit-details-marker]:hidden ${focusRing}`
                  : `inline-flex size-10 cursor-pointer list-none items-center justify-center gap-1.5 rounded-full text-sm font-medium text-ink-700 transition-colors hover:bg-ink-100 whitespace-nowrap sm:w-auto sm:px-3 [&::-webkit-details-marker]:hidden ${focusRing}`}
              >
                <History aria-hidden className={panel ? `size-4 ${panel.fullPage ? 'text-ink-900' : 'text-ink-500'}` : 'size-4'} />
                <span className={labelHidden}>{t('assistant.history')}</span>
                {panel && <span aria-hidden className={panel.fullPage ? 'max-md:hidden' : undefined}>{t('editor.aiPanel.historyShort')}</span>}
              </summary>
              <div className={`absolute z-20 w-[min(20rem,calc(100vw-2rem))] ${panel ? `top-full mt-2 ${panel.fullPage ? 'max-md:right-0 md:left-0' : 'left-0'}` : 'right-0 top-12'} rounded-xl border border-ink-200 bg-white p-2 shadow-lg`}>
                <ul className="max-h-72 space-y-0.5 overflow-auto">
                  {conversations.map((row) => {
                    const updated = new Date(row.updatedAt);
                    return (
                      <li key={row.id} className="group/item flex items-center gap-1">
                        <button
                          aria-current={row.id === conversation ? 'true' : undefined}
                          className="min-w-0 flex-1 rounded-lg px-3 py-2.5 text-left text-sm text-ink-900 hover:bg-ink-50 aria-[current=true]:bg-emerald-100 aria-[current=true]:font-medium"
                          onClick={() => void select(row.id)}
                        >
                          <span className="block truncate">
                            {row.title || t('assistant.untitled')}
                          </span>
                          {!Number.isNaN(updated.getTime()) && (
                            <span className="block text-xs font-normal text-ink-500">
                              {updated.toLocaleDateString(i18n.language)}
                            </span>
                          )}
                        </button>
                        <button
                          disabled={busy}
                          className="flex size-11 shrink-0 items-center justify-center rounded-lg text-ink-500 hover:bg-danger-600/10 hover:text-danger-600 focus-visible:opacity-100 disabled:opacity-40 group-focus-within/item:opacity-100 group-hover/item:opacity-100 [@media(hover:hover)]:opacity-0"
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
                    );
                  })}
                </ul>
                {!conversations.length && (
                  <p className="px-3 py-4 text-center text-sm text-ink-700">
                    {t('assistant.noHistory')}
                  </p>
                )}
                {hasMore && (
                  <button
                    disabled={busy || loading}
                    className="mt-1 h-11 w-full rounded-lg text-sm font-medium text-emerald-600 hover:bg-emerald-100 disabled:opacity-50"
                    onClick={() => {
                      const run = start();
                      void list(run.signal, page + 1, true).catch(() => {
                        if (!run.signal.aborted) reportError('CHAT_FAILED');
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
            className={panel
              ? panel.fullPage
                ? `${pageButton} ai-glass-btn ai-glass-btn--primary ${focusRing}`
                : `${panelPill} border-emerald-100 bg-emerald-100 text-emerald-600 hover:border-emerald-400 ${focusRing}`
              : `inline-flex h-10 items-center gap-1.5 whitespace-nowrap rounded-full border border-ink-200 text-sm font-medium text-ink-900 transition-colors hover:bg-ink-100 px-3 max-sm:w-10 max-sm:justify-center max-sm:px-0 ${focusRing}`}
            onClick={reset}
          >
            <Plus aria-hidden className="size-4" />
            <span className={labelHidden}>{t('assistant.new')}</span>
            {panel && <span aria-hidden className={panel.fullPage ? 'max-md:hidden' : undefined}>{t('editor.aiPanel.newChatShort')}</span>}
          </button>
        </div>
      </HeaderElement>
      <div className={`ai-chat-surface relative min-h-0 flex-1 ${panel?.fullPage ? 'md:col-start-2 md:row-start-1' : ''}`}>
        <div
          ref={log}
          className="absolute inset-0 z-[1] overflow-y-auto overscroll-contain"
          role="log"
          aria-live="polite"
          aria-label={t('assistant.messages')}
          aria-busy={busy}
          onScroll={(event) => {
            const box = event.currentTarget;
            const near = box.scrollHeight - box.scrollTop - box.clientHeight <= 120;
            stuck.current = near;
            setShowJump(!near);
            if (near) setNewCard(false);
          }}
          onWheel={() => { userScrolled.current = true; }}
          onTouchMove={() => { userScrolled.current = true; }}
        >
          <div className={`mx-auto flex min-h-full w-full ${column} flex-col gap-6 px-4 py-6`}>
            {panel?.view === 'home' && <AssistantHomeContent renderHome={panel.home} onSendPrompt={(prompt) => { void send(undefined, prompt); }} onFocusComposer={focusComposer} disabled={busy || loading || readingPhoto || !allowed} />}
            <div hidden={panel?.view === 'home'} className={panel?.view === 'home' ? 'hidden' : 'contents'}>
            {loading && (
              <div role="status" className="space-y-2 text-sm text-ink-700">
                <p>{t('assistant.loading')}</p>
                <SkeletonLines />
              </div>
            )}
            {!loading && !messages.length && (
              <div className="ai-welcome relative isolate my-auto flex flex-col items-start py-6 text-left">
                {/* One soft, static copper cloud ties the welcome to the chat haze; decorative only. */}
                <span aria-hidden className="pointer-events-none absolute -left-8 -top-10 -z-10 size-60 rounded-full bg-ai-bubble/[0.13] blur-3xl" />
                <h2 className="ai-welcome-item max-w-[18ch] font-display text-[30px] font-semibold leading-[1.08] tracking-[-0.03em] text-ink-950 [font-optical-sizing:auto] [text-wrap:balance] sm:max-w-[22ch] sm:text-4xl">
                  {t('assistant.welcome')}
                </h2>
                <p className="ai-welcome-item mt-3 max-w-md text-chat text-ink-700 [text-wrap:balance]">{t('assistant.intro')}</p>
                {panel?.fullPage && <MascotWelcome className="ai-welcome-item mt-3 w-full max-w-[11rem] min-[400px]:max-w-[20rem] [@media(max-height:640px)]:hidden" />}
                {allowed && (
                  <div className="mt-7 flex flex-wrap gap-2.5">
                    {(['chairs', 'compare', 'budget'] as const).map((key) => (
                      <button
                        key={key}
                        type="button"
                        className={`ai-glass-btn ai-welcome-item min-h-11 cursor-pointer rounded-[1.375rem] px-4 py-2.5 text-left text-sm font-medium leading-snug ${focusRing}`}
                        onClick={() => void send(undefined, t(`assistant.prompts.${key}`))}
                      >
                        {t(`assistant.prompts.${key}`)}
                      </button>
                    ))}
                  </div>
                )}
              </div>
            )}
            {messages.map((row) =>
              row.role === 'user' ? (
                <article key={row.id} data-role="user" className={`flex justify-end ${row.fresh ? 'chat-send-in' : ''}`}>
                  <p className="sr-only">{t('assistant.you')}</p>
                  <div className={`max-w-[85%] ${panel?.fullPage ? 'ai-haze-user' : ''} rounded-2xl rounded-br-md bg-emerald-600 px-4 py-2.5 text-chat text-white shadow-sm`}>
                    <ChatText text={row.text} products={row.products} variant="user" />
                  </div>
                </article>
              ) : (
                <article key={row.id} data-message-id={row.id} className={`min-w-0 ${row.fresh ? 'chat-reply-in' : ''}`}>
                  <p className="mb-1.5 flex items-center gap-2 text-xs font-semibold text-ink-700">
                    <MascotAvatar size={24} />
                    {t('assistant.title')}
                    {row.tier && (
                      <span className="rounded-full bg-ink-100 px-2 py-0.5 font-medium text-ink-700">
                        {t(`assistant.modes.${row.tier}`)}
                      </span>
                    )}
                  </p>
                  {/* The copper bubble appears only once text exists; while waiting, only the "preparing an answer" row shimmers. */}
                  {row.text.trim() !== '' && <div data-testid="assistant-text-bubble" className={`max-w-[90%] ${panel?.fullPage ? 'ai-haze-ai' : ''} rounded-2xl rounded-bl-md bg-ai-bubble px-4 py-3 font-medium text-ai-bubble-ink shadow-sm`}>
                    <ChatText text={row.text} products={row.products} variant="assistant" />
                  </div>}
                  {row.truncated && !(stopped && row.id === stoppedMessageId) && (
                    <p className="mt-2 flex items-center gap-1.5 text-xs text-ink-700">
                      <AlertCircle aria-hidden className="size-3.5 shrink-0 text-warning-600" />
                      {t('assistant.partial')}
                    </p>
                  )}
                  <DesignCards message={row} onPlacementConfirmed={onPlacementConfirmed} />
                  {authenticated && row.layoutAlternativesRequest && panel?.active !== false && panel?.view !== 'home' && (
                    <DesignAlternativesPanel request={row.layoutAlternativesRequest} turnPending={busy} />
                  )}
                  <CommerceCards message={row} />
                  {row.map && <StoreMiniMap map={row.map} />}
                  {row.products.length > 0 && (
                    <div className="-mx-4 mt-3 flex snap-x snap-mandatory scroll-px-4 gap-3 overflow-x-auto px-4 pb-2 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
                      {row.products.map((product) => (
                        <div
                          key={product.id}
                          className="group relative flex w-44 shrink-0 snap-start flex-col overflow-hidden rounded-2xl bg-white shadow-sm ring-1 ring-ink-950/5 transition-shadow has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-offset-2 has-[:focus-visible]:outline-emerald-500 hover:shadow-lg motion-safe:transition-[box-shadow,transform] motion-safe:hover:-translate-y-0.5 sm:w-48"
                        >
                          <div className="aspect-[4/3] overflow-hidden bg-ink-100">
                            {safeImage(product.image) && (
                              <img
                                alt=""
                                src={product.image}
                                loading="lazy"
                                className="size-full object-cover motion-safe:transition-transform motion-safe:duration-300 motion-safe:group-hover:scale-[1.04]"
                              />
                            )}
                          </div>
                          {authenticated && (
                            <div className="absolute right-2 top-2 z-10">
                              <FavoriteIconButton productId={product.id} prominent />
                            </div>
                          )}
                          <div className="flex flex-1 flex-col p-3">
                            <Link
                              className="line-clamp-2 min-h-[2.6rem] text-base font-semibold leading-snug text-ink-950 after:absolute after:inset-0 hover:text-emerald-600"
                              to={`/p/${encodeURIComponent(product.slug)}`}
                            >
                              {product.name}
                            </Link>
                            <p className="mt-0.5 truncate text-xs text-ink-700">{product.vendor}</p>
                            {product.displayOnly && <DisplayOnlyBadge className="ml-0 mt-1 self-start" />}
                            <div className="mt-auto flex items-end justify-between gap-2 pt-3">
                              <p
                                className={`min-w-0 text-sm tabular-nums ${product.price === null ? 'font-normal text-ink-700' : 'text-base font-bold text-ink-950'}`}
                              >
                                {product.price === null
                                  ? t('assistant.priceUnavailable')
                                  : `${product.price.toLocaleString(i18n.language)} ${product.currency}`}
                              </p>
                              <Link
                                className="relative z-10 flex size-8 shrink-0 items-center justify-center rounded-full bg-emerald-100 text-emerald-600 transition-colors hover:bg-emerald-600 hover:text-white group-hover:bg-emerald-600 group-hover:text-white focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500"
                                to={`/p/${encodeURIComponent(product.slug)}`}
                              >
                                <span className="sr-only">{t('assistant.viewProduct')}</span>
                                <ArrowUpRight aria-hidden className="size-4" />
                              </Link>
                            </div>
                          </div>
                        </div>
                      ))}
                    </div>
                  )}
                </article>
              ),
            )}
            {discardNote !== null && !busy && (
              <p role="status" data-testid="assistant-discard-note" className="text-center text-xs text-ink-700">{t('assistant.discardNote')}</p>
            )}
            {busy && (
              <div className="flex flex-wrap items-center gap-2">
                {busy && (!streaming || messages[messages.length - 1]?.text.trim() === '') && (
                  <p role="status" className="flex items-center gap-2 text-sm text-ink-700">
                    <SkeletonBar className="h-3 w-12" />
                    {t('assistant.thinking')}
                  </p>
                )}
                {Object.entries(tools).filter(([, state]) => state !== 'done').map(([name, state]) => (
                  <p
                    key={name}
                    className={`inline-flex items-center gap-1.5 rounded-full border px-3 py-1 text-xs ${
                      state === 'started'
                        ? 'border-emerald-400/40 bg-emerald-100 text-ink-900'
                        : 'border-danger-600/30 bg-danger-600/10 text-ink-900'
                    }`}
                    role="status"
                  >
                    {state === 'started' ? (
                      <SkeletonBar className="h-3 w-8" />
                    ) : (
                      <AlertCircle aria-hidden className="size-3.5 text-danger-600" />
                    )}
                    {toolLabel(t, name)}
                    <> · {toolStatusLabel(t, state)}</>
                  </p>
                ))}
              </div>
            )}
            {stopped && !busy && (
              <p className="text-sm text-ink-700">
                {t('assistant.stopped')}
                {resend && <>
                  <span aria-hidden> · </span>
                  <button type="button" className={`inline-flex min-h-11 items-center px-2 text-sm font-semibold text-emerald-700 hover:underline ${focusRing}`} onClick={() => void send(undefined, resend.text, true)}>
                    {t('assistant.retry')}
                  </button>
                </>}
              </p>
            )}
            {notice && (
              <p
                role="status"
                className="flex items-start gap-2.5 rounded-xl bg-ink-100 px-4 py-3 text-sm text-ink-900"
              >
                <Info aria-hidden className="mt-0.5 size-4 shrink-0 text-ink-700" />
                {t(`assistant.notices.${notice}`)}
              </p>
            )}
            {showBanner && (
              <div
                role="alert"
                className={`flex items-start gap-2.5 rounded-xl border px-4 py-3 text-sm text-ink-950 ${
                  recoverable
                    ? 'border-copper-500/30 bg-copper-100'
                    : 'border-danger-600/30 bg-danger-600/10'
                }`}
              >
                <AlertCircle
                  aria-hidden
                  className={`mt-0.5 size-4 shrink-0 ${recoverable ? 'text-copper-600' : 'text-danger-600'}`}
                />
                <div className="min-w-0">
                  <p>{t(`assistant.errors.${errorKey}`)}</p>
                  {resend && resend.code === error && !busy && (
                    <button type="button" className={`${ctaSecondary} mt-2`} onClick={() => void send(undefined, resend.text, true)}>
                      {t('assistant.retry')}
                    </button>
                  )}
                  {errorKey === 'CHAT_TOO_LONG' && (
                    <button type="button" className={`${ctaSecondary} mt-2`} onClick={reset}>
                      {t('assistant.new')}
                    </button>
                  )}
                </div>
              </div>
            )}
            {upgrade && (
              <div
                role={error ? 'alert' : undefined}
                className="rounded-xl border border-emerald-400/40 bg-emerald-100 p-4 text-sm text-ink-900"
              >
                <div className="flex items-start gap-3">
                  <span className="flex size-8 shrink-0 items-center justify-center rounded-lg bg-white text-emerald-600">
                    <Lock aria-hidden className="size-4" />
                  </span>
                  <div className="min-w-0 pt-1">
                    <p className="font-medium">
                      {t('assistant.upgrade', {
                        plan: upgradeInfo.currentPlan?.name ?? status?.currentPlan.name ?? '',
                      })}
                    </p>
                    {upgradeInfo.requiredTier && (
                      <p className="mt-1 text-ink-700">
                        {t('assistant.requiredMode', {
                          mode: t(`assistant.modes.${upgradeInfo.requiredTier}`),
                        })}
                      </p>
                    )}
                  </div>
                </div>
                <div className="mt-3 flex flex-wrap gap-2">
                  <Link to="/plans" className={ctaPrimary}>
                    {t('assistant.plans')}
                  </Link>
                  {canContinueFast && (
                    <button
                      className={ctaText}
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
              <p
                role="status"
                className="rounded-xl border border-ink-200 bg-ink-50 p-4 text-center text-sm text-ink-700"
              >
                {t('assistant.disabled')}
              </p>
            )}
            {!loading && config?.enabled && !authenticated && !config.anonymousEnabled && (
              <div className="ai-composer rounded-[28px] p-4 text-center text-sm">
                <Link className={ctaPrimary} to="/login" state={{ returnTo: '/assistant' }}>
                  {t('assistant.signIn')}
                </Link>
              </div>
            )}
            <div ref={end} />
            </div>
          </div>
        </div>
        <p aria-live="polite" className="sr-only">{newCard ? t('assistant.newCardAnnounce') : ''}</p>
        {showJump && panel?.view !== 'home' && (
          <button
            type="button"
            className={`absolute bottom-3 left-1/2 z-[2] inline-flex h-9 -translate-x-1/2 before:absolute before:-inset-y-1 before:inset-x-0 before:content-[''] items-center gap-1.5 rounded-full border border-ink-200 bg-white px-3 text-xs font-medium text-ink-900 shadow-sm hover:bg-ink-50 ${focusRing}`}
            onClick={() => {
              const box = log.current;
              if (box) box.scrollTop = box.scrollHeight;
              stuck.current = true;
              setShowJump(false);
              setNewCard(false);
            }}
          >
            <ArrowDown aria-hidden className="size-3.5" />
            {newCard ? t('assistant.jumpToNewCard') : t('assistant.jumpToLatest')}
          </button>
        )}
      </div>
      {allowed && (
        <form
          className={`shrink-0 px-4 pb-[max(1rem,env(safe-area-inset-bottom))] pt-3 ${panel?.fullPage ? 'md:col-start-2 md:row-start-2' : ''} ${panel ? 'bg-transparent' : 'border-t border-ink-100 bg-white/85 backdrop-blur-sm md:border-t-0'}`}
          onSubmit={(event) => void send(event)}
        >
          <div className={`mx-auto w-full ${column}`}>
            <div className="ai-composer rounded-[28px] p-2.5">
              {authenticated && (
                <div id="assistant-photo" hidden={!photoVisible} className="mx-1 mb-2 rounded-2xl bg-ink-950/[0.04] p-3">
                  <label className="flex items-start gap-2 text-xs text-ink-700">
                    <input
                      type="checkbox"
                      className="mt-0.5 size-4 shrink-0 accent-emerald-600"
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
                    <div className="mt-3 flex flex-wrap items-center gap-3">
                      <label
                        className={`ai-chip inline-flex h-9 max-sm:h-11 cursor-pointer items-center gap-1.5 rounded-full px-3 text-xs font-medium text-ink-900 has-[:focus-visible]:outline-2 has-[:focus-visible]:outline-emerald-600 ${busy || loading ? 'pointer-events-none opacity-50' : ''}`}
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
                        <span role="status" className="text-xs text-ink-700">
                          {t('assistant.photo.reading')}
                        </span>
                      )}
                      {photo && (
                        <div className="relative">
                          <img
                            alt={t('assistant.photo.preview')}
                            src={`data:${photo.mediaType};base64,${photo.data}`}
                            className="size-12 rounded-lg object-cover ring-1 ring-ink-200"
                          />
                          <button
                            type="button"
                            aria-label={t('assistant.photo.remove')}
                            className={`absolute -right-2 -top-2 flex size-6 items-center justify-center rounded-full bg-ink-900 text-white before:absolute before:-inset-2.5 before:content-[''] ${focusRing}`}
                            onClick={clearPhoto}
                          >
                            <X aria-hidden className="size-3.5" />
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
                rows={1}
                placeholder={t('assistant.input')}
                className="block max-h-40 min-h-11 w-full resize-none bg-transparent px-3 py-2.5 text-chat text-ink-950 [field-sizing:content] placeholder:text-ink-500 focus:outline-none"
                disabled={loading}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
                    if (busy) { event.preventDefault(); return; }
                    event.preventDefault();
                    void send();
                  }
                }}
              />
              {dictation.state !== 'idle' && <p role="status" className="px-3 py-1 text-xs text-emerald-700">{t(`assistant.dictation.${dictation.state}`)}</p>}
              {dictation.interim && <p aria-label={t('assistant.dictation.interim')} className="max-h-16 overflow-auto px-3 py-1 text-xs text-ink-500">{dictation.interim}</p>}
              {dictation.error && <p role="status" className="px-3 py-1 text-xs text-danger-600">{t(`assistant.dictation.errors.${dictation.error}`)}</p>}
              <div className="flex min-w-0 items-center gap-1 px-0.5 pt-1">
                {panel?.actions ? (
                  <details ref={actionsBox} className="relative" onClick={(event) => {
                    if (event.target instanceof Element && event.target.closest('button')) event.currentTarget.open = false;
                  }} onKeyDown={(event) => {
                    if (event.key === 'Escape' && actionsBox.current?.open) {
                      event.preventDefault(); event.stopPropagation(); actionsBox.current.open = false;
                      actionsBox.current.querySelector<HTMLElement>('summary')?.focus();
                    }
                  }}>
                    <summary aria-controls="assistant-actions-menu" aria-label={t('editor.aiPanel.actionsMenu')} className="ai-icon-btn inline-flex size-11 cursor-pointer list-none items-center justify-center rounded-full sm:size-10 [&::-webkit-details-marker]:hidden">
                      <Plus aria-hidden className="size-5" />
                    </summary>
                    <div id="assistant-actions-menu" className="absolute bottom-full left-0 z-30 mb-2 flex w-64 max-w-[calc(100vw-3rem)] flex-col rounded-xl border border-ink-200 bg-white p-2 shadow-lg">
                      {panel.actions}
                      {authenticated && <button type="button" disabled={busy || loading} className={`flex min-h-11 items-center gap-2 rounded-lg px-3 text-left text-sm text-ink-950 hover:bg-ink-100 disabled:opacity-50 ${focusRing}`} onClick={togglePhotoOptions}>
                        <ImagePlus aria-hidden className="size-4" />{t('editor.aiPanel.photo')}
                      </button>}
                    </div>
                  </details>
                ) : (authenticated && (
                  <button
                    type="button"
                    aria-label={t('assistant.photo.options')}
                    title={t('assistant.photo.options')}
                    aria-expanded={photoVisible}
                    aria-controls="assistant-photo"
                    disabled={busy || loading}
                    className="ai-icon-btn inline-flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full disabled:cursor-default disabled:opacity-50 sm:size-10"
                    onClick={togglePhotoOptions}
                  >
                    <ImagePlus aria-hidden className="size-5" />
                  </button>
                ))}
                <div className="flex min-w-0 flex-1 items-center gap-2">
                  <label className="sr-only" htmlFor="assistant-mode">
                    {t('assistant.mode')}
                  </label>
                  <div className="relative min-w-0 max-w-full">
                    {modeLocked && (
                      <Lock
                        aria-hidden
                        data-testid="mode-lock"
                        className="pointer-events-none absolute left-3 top-1/2 size-3.5 -translate-y-1/2 text-copper-600"
                      />
                    )}
                    <select
                      id="assistant-mode"
                      value={mode}
                      disabled={busy}
                      className={`ai-chip h-9 max-sm:h-11 w-full min-w-0 truncate cursor-pointer appearance-none rounded-full border-0 text-xs font-medium text-ink-900 focus:outline-none disabled:cursor-default disabled:opacity-50 ${modeLocked ? 'ai-chip--locked pl-8 pr-7' : 'pl-3 pr-7'}`}
                      onChange={(event) => {
                        const next = event.target.value as ChatMode;
                        setMode(next);
                        if (lockedMode(next)) reportError('CHAT_UPGRADE_REQUIRED');
                        else setError(null);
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
                          <option key={value} value={value} disabled={authenticated ? !jobModes.includes(value) : locked}>
                            {t(`assistant.modes.${value}`)}
                            {locked
                              ? ` · ${authenticated ? t(jobModes.includes(value) ? 'assistant.upgradeMode' : 'plans.unavailable') : t('assistant.signIn')}`
                              : value !== 'auto' && status
                                ? ` · ${status.currentPlan.name}`
                                : ''}
                          </option>
                        );
                      })}
                    </select>
                    <ChevronDown
                      aria-hidden
                      className="pointer-events-none absolute right-2.5 top-1/2 size-3.5 -translate-y-1/2 text-ink-500"
                    />
                  </div>
                  {tier && (
                    <span className="hidden truncate text-xs text-ink-700 sm:inline">
                      {t(`assistant.modes.${tier}`)}
                    </span>
                  )}
                </div>
                <DictationControl controller={dictation} language={dictationLanguage} onLanguage={(language) => { dictation.cancel(); setDictationLanguage(language); }} disabled={!dictationEnabled} onStart={focusComposer} />
                {busy ? (
                  // Distinct keys: without them React reuses this <button> for Send and flips it to type="submit"
                  // inside the click, so the browser would submit the form and send the draft after Stop.
                  <button
                    key="stop"
                    type="button"
                    aria-label={t('assistant.stop')}
                    title={t('assistant.stop')}
                    className="ai-send ai-send--stop flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full sm:size-10"
                    onClick={(event) => {
                      event.preventDefault();
                      const rowId = turnRow.current;
                      const previousSend = lastSend.current;
                      active.current?.abort();
                      setBusy(false);
                      setTools({});
                      editor.current?.focus();
                      if (currentMessages.current.some((row) => row.id === rowId)) {
                        setStopped(true);
                        setStoppedMessageId(rowId);
                        setResend(previousSend && { text: previousSend.text, code: null });
                        setMessages((old) => old.map((row) => row.id === rowId ? { ...row, truncated: true } : row));
                      }
                    }}
                  >
                    <Square aria-hidden className="size-4 fill-current" />
                  </button>
                ) : (
                  <button
                    key="send"
                    className="ai-send flex size-11 shrink-0 cursor-pointer items-center justify-center rounded-full disabled:cursor-default sm:size-10"
                    type="submit"
                    aria-label={t('assistant.send')}
                    title={t('assistant.send')}
                    disabled={(!input.trim() && !photo) || loading || readingPhoto}
                  >
                    <ArrowUp aria-hidden className="size-5" />
                  </button>
                )}
              </div>
            </div>
            <p className={`mt-2.5 flex flex-wrap items-center justify-center gap-x-3 gap-y-1 text-caption ${panel ? 'text-ink-700' : 'text-ink-500'}`}>
              {creditCost !== null && <span>{t('assistant.creditCost', { n: creditCost })}</span>}
              {status && (
                <span className={status.dailyLeft <= 3 ? 'font-medium text-warning-800' : undefined}>
                  {t('assistant.credits', {
                    credits: status.creditsLeft.toLocaleString(i18n.language, {
                      maximumFractionDigits: 1,
                    }),
                    daily: status.dailyLeft,
                  })}
                </span>
              )}
              <span className="hidden md:inline [@media(hover:none)]:hidden">
                {t('assistant.keyboard')}
              </span>
            </p>
          </div>
        </form>
      )}
    </div>
  );
}
