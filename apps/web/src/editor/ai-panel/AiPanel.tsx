import { ArrowLeft, ArrowUpRight, House, LayoutGrid, Search, Sparkles, X } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { Assistant } from '../../assistant/Assistant';
import { useMe } from '../../auth/auth.api';
import { useAuthStore } from '../../auth/auth.store';
import { formatPrice } from '../../catalog/catalog.api';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { useAiStore } from '../ai/ai.store';
import { useEditorStore } from '../editor.store';
import { AiSheetContent } from '../sheets/AiSheet';
import { progressKey } from '../sheets/AiPending';
import { Sheet } from '../sheets/Sheet';
import { useAiPanelStore } from './ai-panel.store';

const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600';
const iconButton = `inline-flex size-11 shrink-0 items-center justify-center rounded-full text-ink-950 hover:bg-ink-50 ${focus}`;

/** Flat, decorative room illustration: only existing theme colours, no remote asset or generated image. */
function RoomIllustration({ compact }: { compact: boolean }) {
  return <svg aria-hidden="true" viewBox="0 0 200 190" className={`pointer-events-none absolute bottom-0 right-0 ${compact ? 'h-28 w-32 opacity-40' : 'h-44 w-44'}`}>
    <path d="M0 151h200v39H0z" className="fill-accent-100" />
    <ellipse cx="98" cy="170" rx="75" ry="12" className="fill-copper-100" />
    <rect x="112" y="22" width="54" height="82" rx="27" className="fill-ink-50 stroke-copper-500" strokeWidth="2" />
    <path d="M139 22v82m-27-41h54" className="stroke-copper-500" strokeWidth="2" />
    <rect x="30" y="35" width="37" height="29" rx="2" className="fill-ink-950" />
    <rect x="35" y="40" width="27" height="19" className="fill-accent-100" />
    <circle cx="48" cy="49" r="6" className="fill-accent-500" />
    <rect x="35" y="105" width="105" height="44" rx="12" className="fill-emerald-600" />
    <rect x="25" y="125" width="126" height="30" rx="11" className="fill-emerald-500" />
    <path d="M42 154v10m92-10v10m47-72v67" className="stroke-ink-950" strokeWidth="4" />
    <path d="m168 92 6-20h14l5 20z" className="fill-copper-500" />
    <ellipse cx="181" cy="161" rx="12" ry="4" className="fill-ink-950" />
    <rect x="4" y="134" width="22" height="20" rx="3" className="fill-copper-600" />
    <circle cx="15" cy="116" r="12" className="fill-emerald-600" />
    <circle cx="8" cy="128" r="8" className="fill-emerald-500" />
    <circle cx="23" cy="128" r="8" className="fill-emerald-500" />
  </svg>;
}

function ProposalStrip() {
  const { t } = useTranslation();
  const phase = useAiStore((state) => state.phase);
  const proposal = useAiStore((state) => state.proposal);
  const resume = useAiStore((state) => state.resume);
  const note = useAiStore((state) => state.pendingNote);
  const since = useAiStore((state) => state.pendingSince);
  const blocked = useAiPanelStore((state) => state.blockedPlacement);
  const userId = useAuthStore((state) => state.principal?.id);
  const designId = useEditorStore((state) => state.designId);
  const queued = blocked?.userId === userId && blocked?.designId === designId ? blocked : null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (phase !== 'pending') return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [phase]);
  if (phase !== 'pending' && phase !== 'review' && !resume) return null;
  const amount = proposal?.addedTotalTry ?? proposal?.band?.proposalTotal;
  return <section data-testid="ai-panel-proposal-strip" aria-label={t('editor.aiPanel.proposal')} className="shrink-0 border-b border-ink-200 bg-ink-50 p-3">
    <div className="space-y-3 rounded-xl bg-ink-950 p-4 text-ink-50">
      <p role="status" className="text-sm font-semibold">
        {phase === 'pending' ? t('editor.aiPanel.pending') : proposal ? t('editor.aiPanel.ready', { n: proposal.aiItemIds.length }) : t('editor.aiPanel.unfinished')}
        {phase === 'review' && amount !== undefined && <span className="text-copper-100"> · {formatPrice(amount)}</span>}
      </p>
      {phase === 'pending' && <p className="text-xs text-ink-200">{t(`editor.ai.progress.${progressKey(note, Math.max(0, Math.floor((now - since) / 1000)))}`)}</p>}
      <div className="flex gap-2">
        <button type="button" className={`min-h-11 flex-1 rounded-lg bg-emerald-600 px-3 text-sm font-semibold text-ink-50 hover:bg-emerald-500 ${focus}`} onClick={() => {
          useAiPanelStore.getState().show('proposal');
          const ai = useAiStore.getState();
          if (ai.resume && ai.phase !== 'pending' && ai.phase !== 'review') ai.fetchResume();
        }}>{t('editor.aiPanel.review')}</button>
        <button type="button" className={`min-h-11 flex-1 rounded-lg border border-ink-300 px-3 text-sm font-semibold hover:bg-ink-900 ${focus}`} onClick={() => {
          const ai = useAiStore.getState(); ai.discardResume(); ai.discard();
          const panel = useAiPanelStore.getState();
          panel.setBlockedPlacement(null);
          if (queued) panel.requestPlacement(queued); else panel.show('home');
        }}>{t(queued ? 'assistant.design.discardAndStart' : 'editor.aiPanel.discard')}</button>
      </div>
    </div>
  </section>;
}

export function AiPanel({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const wide = useMediaQuery('(min-width: 768px)');
  const view = useAiPanelStore((state) => state.view);
  const designId = useEditorStore((state) => state.designId);
  const userId = useAuthStore((state) => state.principal?.id);
  const itemCount = useEditorStore((state) => state.scene?.items.length ?? 0);
  const phase = useAiStore((state) => state.phase);
  const resume = useAiStore((state) => state.resume);
  // The existing allowance only; nothing is shown until the entitlements have loaded.
  const allowanceLeft = useMe().data?.entitlements?.aiAllowanceRemaining;
  const dialog = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  const compact = view !== 'home' || phase === 'pending' || phase === 'review' || Boolean(resume);
  useEffect(() => {
    const previous = document.activeElement as HTMLElement | null;
    const overflow = document.body.style.overflow;
    const node = dialog.current;
    if (wide) {
      document.body.style.overflow = 'hidden';
      if (node?.showModal) node.showModal();
      else node?.setAttribute('open', '');
      close.current?.focus();
    }
    return () => {
      node?.close?.();
      if (wide) document.body.style.overflow = overflow;
      if (previous?.isConnected) previous.focus();
    };
  }, [wide]);
  useEffect(() => {
    // Start each view/phase expanded so the pinned proposal and composer remain visible. Manual sheet dragging stays available.
    useEditorStore.getState().setSheetSnap('full');
  }, [view, phase]);
  const show = (next: 'home' | 'chat' | 'proposal') => useAiPanelStore.getState().show(next);
  const rearrange = () => {
    if (!designId || !userId || !itemCount) return;
    useAiPanelStore.getState().requestPlacement({ kind: 'rearrange', designId, userId });
  };
  const actions = <>
    <button type="button" className={`min-h-11 w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-ink-100 ${focus}`} onClick={() => show('proposal')}>{t('editor.aiPanel.design')}</button>
    <button type="button" disabled={!itemCount || !userId} className={`min-h-11 w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-ink-100 disabled:cursor-not-allowed disabled:opacity-50 ${focus}`} onClick={rearrange}>{t('editor.aiPanel.rearrange')}</button>
    <button type="button" className={`min-h-11 w-full rounded-lg px-3 py-2 text-left text-sm hover:bg-ink-100 ${focus}`} onClick={() => show('chat')}>{t('editor.aiPanel.chat')}</button>
  </>;
  const trap = (event: KeyboardEvent) => {
    if (event.key === 'Escape') { event.preventDefault(); event.stopPropagation(); onClose(); return; }
    if (event.key !== 'Tab') return;
    const scope = wide ? dialog.current : content.current?.closest('[role="dialog"]');
    const elements = [...(scope?.querySelectorAll<HTMLElement>('button:not([disabled]),a[href],select:not([disabled]),textarea:not([disabled]),input:not([disabled]),summary,[tabindex="0"]') ?? [])]
      .filter((element) => !element.closest('[hidden],[inert]'));
    const first = elements[0]; const last = elements.at(-1);
    if (event.shiftKey && document.activeElement === first) { event.preventDefault(); last?.focus(); }
    else if (!event.shiftKey && document.activeElement === last) { event.preventDefault(); first?.focus(); }
  };
  const body = <div ref={content} data-testid="ai-panel" onKeyDown={trap} className={`flex min-h-0 flex-col overflow-hidden bg-ink-50 font-sans text-ink-950 ${wide ? 'h-full' : 'h-[min(76dvh,52rem)]'}`}>
    <header className={`relative shrink-0 overflow-hidden bg-copper-100 ${compact ? 'min-h-24' : 'min-h-56'}`}>
      <RoomIllustration compact={compact} />
      <div className="relative z-10 flex items-center gap-2 px-4 pt-3">
        {view !== 'home' && <button type="button" aria-label={t('editor.aiPanel.back')} className={iconButton} onClick={() => show('home')}><ArrowLeft className="size-5" aria-hidden /></button>}
        <span className="flex size-11 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-ink-50"><Sparkles className="size-5" aria-hidden /></span>
        <h2 id="ai-panel-heading" className="min-w-0 flex-1 text-sm font-semibold">{t('editor.aiPanel.title')}</h2>
        {wide && <button ref={close} type="button" aria-label={t('common.close')} className={`${iconButton} bg-ink-50`} onClick={onClose}><X className="size-5" aria-hidden /></button>}
      </div>
      {!compact && <div className="relative z-10 max-w-[66%] px-5 pb-5 pt-4"><p aria-hidden className="mb-1 text-xs font-semibold uppercase tracking-wider text-ink-700">{t('editor.aiPanel.eyebrow')}</p><p className="text-[27px] font-bold leading-tight tracking-tight">{t('editor.aiPanel.homeTitle')}</p><p className="mt-2 text-xs leading-5">{t('editor.aiPanel.subtitle')}</p></div>}
    </header>
    <ProposalStrip />
    <div hidden={view === 'proposal'} className="min-h-0 flex-1">
      <Assistant key={`${userId ?? 'guest'}:${designId ?? ''}`} designId={designId ?? undefined} panel={{
        view: view === 'home' ? 'home' : 'chat', active: view !== 'proposal', onChat: () => show('chat'), onHome: () => show('home'), actions,
        home: ({ sendPrompt, disabled }) => <div className="space-y-4 p-4">
          <div className="grid grid-cols-2 gap-3">
            <button type="button" className={`col-span-2 flex min-h-32 items-center gap-4 rounded-xl bg-emerald-600 p-5 text-left text-ink-50 hover:bg-emerald-500 ${focus}`} onClick={() => show('proposal')}><span className="flex-1"><strong className="block text-lg">{t('editor.aiPanel.design')}</strong><span className="mt-2 block text-xs leading-5 text-emerald-100">{t('editor.aiPanel.designHint')}</span>{allowanceLeft !== undefined && <span data-testid="ai-panel-allowance" className="mt-1 block text-xs font-semibold text-emerald-100">{t('editor.ai.allowance', { n: allowanceLeft })}</span>}</span><House className="size-10 shrink-0" aria-hidden /></button>
            <button type="button" disabled={!itemCount || !userId} aria-describedby={!itemCount ? 'ai-panel-empty-hint' : undefined} className={`flex min-h-36 flex-col items-start justify-between gap-3 rounded-xl border border-ink-200 bg-ink-50 p-4 text-left hover:bg-ink-100 disabled:cursor-not-allowed disabled:opacity-60 ${focus}`} onClick={rearrange}><LayoutGrid className="size-7 text-accent-600" aria-hidden /><span><strong className="block text-sm">{t('editor.aiPanel.rearrange')}</strong><span className="mt-1 block text-xs leading-5 text-ink-700">{t('editor.aiPanel.rearrangeHint')}</span></span></button>
            <button type="button" className={`flex min-h-36 flex-col items-start justify-between gap-3 rounded-xl bg-ink-950 p-4 text-left text-ink-50 hover:bg-ink-900 ${focus}`} onClick={() => show('chat')}><Search className="size-7 text-copper-100" aria-hidden /><span><strong className="block text-sm">{t('editor.aiPanel.chat')}</strong><span className="mt-1 block text-xs leading-5 text-ink-200">{t('editor.aiPanel.chatHint')}</span></span></button>
          </div>
          {!itemCount && <p id="ai-panel-empty-hint" className="text-xs text-ink-700">{t('editor.aiPanel.emptyRoom')}</p>}
          <div className="flex flex-wrap gap-2">{['chair', 'fit', 'budget'].map((key) => <button key={key} type="button" disabled={disabled} onClick={() => sendPrompt(t(`editor.aiPanel.suggestions.${key}`))} className={`inline-flex min-h-11 items-center gap-2 rounded-full border border-ink-200 bg-ink-50 px-3 text-left text-xs hover:bg-ink-100 ${focus}`}><ArrowUpRight className="size-4 shrink-0 text-copper-600" aria-hidden />{t(`editor.aiPanel.suggestions.${key}`)}</button>)}</div>
        </div>,
      }} />
    </div>
    {view === 'proposal' && <div className="min-h-0 flex-1 overflow-y-auto p-4"><AiSheetContent onClose={onClose} /></div>}
  </div>;
  if (!wide) return <Sheet title={t('editor.aiPanel.title')} onClose={onClose}>{body}</Sheet>;
  return createPortal(<dialog ref={dialog} aria-labelledby="ai-panel-heading" aria-modal="true" onCancel={(event) => { event.preventDefault(); onClose(); }} className="fixed inset-y-3 left-auto right-3 m-0 h-[calc(100dvh-1.5rem)] max-h-none w-[420px] max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-2xl border border-ink-200 bg-ink-50 p-0 text-ink-950 shadow-lg backdrop:bg-ink-950/20">{body}</dialog>, document.body);
}
