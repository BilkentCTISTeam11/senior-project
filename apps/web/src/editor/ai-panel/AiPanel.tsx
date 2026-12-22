import { ArrowUpRight, House, LayoutGrid, Search } from 'lucide-react';
import { useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import { AiPanelHero } from '../../assistant/AiPanelHero';
import { MascotAvatar } from '../../assistant/Mascot';
import { Assistant } from '../../assistant/Assistant';
import { useMe } from '../../auth/auth.api';
import { useAuthStore } from '../../auth/auth.store';
import { formatPrice } from '../../catalog/catalog.api';
import { useMediaQuery } from '../../lib/useMediaQuery';
import { useAiStore } from '../ai/ai.store';
import { useEditorStore } from '../editor.store';
import { DesignAlternativesPanel } from '../alternatives/DesignAlternativesPanel';
import { AiSheetContent } from '../sheets/AiSheet';
import { progressKey } from '../sheets/AiPending';
import { Sheet } from '../sheets/Sheet';
import { useAiPanelStore } from './ai-panel.store';

const focus = 'focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-600';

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
  const inline = useAiPanelStore((state) => state.inlinePlacement);
  const view = useAiPanelStore((state) => state.view);
  const queued = blocked?.userId === userId && blocked?.designId === designId ? blocked : null;
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (phase !== 'pending') return;
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [phase]);
  // S1-UX: the proposal view has its own decision footer (Uygula / Vazgeç); a second pair up here would be a second place to decide.
  if (inline || (view === 'proposal' && phase === 'review') || (phase !== 'pending' && phase !== 'review' && !resume)) return null;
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
          // R35-G4: stay in the thread the proposal came from; its end says nothing changed.
          if (queued) panel.requestPlacement(queued); else panel.afterDiscard();
        }}>{t(queued ? 'assistant.design.discardAndStart' : 'editor.aiPanel.discard')}</button>
      </div>
    </div>
  </section>;
}

export function AiPanel({ onClose }: { onClose: () => void }) {
  const { t } = useTranslation();
  const wide = useMediaQuery('(min-width: 768px)');
  const short = useMediaQuery('(max-height: 600px)');
  const view = useAiPanelStore((state) => state.view);
  const designId = useEditorStore((state) => state.designId);
  const userId = useAuthStore((state) => state.principal?.id);
  const itemCount = useEditorStore((state) => state.scene?.items.length ?? 0);
  const phase = useAiStore((state) => state.phase);
  // The user's own wording of the request, only when the request carries it (never invented); shown above the proposal on desktop.
  const userRequest = useAiStore((state) => state.request?.body.userRequest)?.trim();
  const resume = useAiStore((state) => state.resume);
  // The existing allowance only; nothing is shown until the entitlements have loaded.
  const allowanceLeft = useMe().data?.entitlements?.credits?.total;
  const dialog = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const close = useRef<HTMLButtonElement>(null);
  // R35-G5: Back unmounts its own button; focus moves on to the first home action (or the panel heading) instead of falling to <body>.
  const [backFocus, setBackFocus] = useState(0);
  useEffect(() => {
    if (!backFocus) return;
    const target = content.current?.querySelector<HTMLElement>('[data-ai-home-first]') ?? content.current?.querySelector<HTMLElement>('#ai-panel-heading');
    if (!target) return;
    if (!target.matches('button,a[href],input,textarea,select')) target.setAttribute('tabindex', '-1');
    target.focus();
  }, [backFocus]);
  const stripShown = phase === 'pending' || phase === 'review' || Boolean(resume);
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
    // S1-UX phase A: on a phone the home and proposal views open at half height (the room stays visible above; the chevron or the
    // handle expands it). The chat thread keeps opening full (thread and composer); focusing a text field also raises the sheet.
    // A manual drag or the chevron holds until the view or phase changes. Desktop ignores the snap.
    // The home view with the pending-proposal strip above it is too crowded for half, so it opens full too.
    // On a short viewport (landscape, keyboard-sized) half cannot hold the decision footer, so it opens full there.
    useEditorStore.getState().setSheetSnap(view === 'chat' || short || (view === 'home' && stripShown) ? 'full' : 'half');
  }, [view, phase, short, stripShown]);
  const show = (next: 'home' | 'chat' | 'proposal') => useAiPanelStore.getState().show(next);
  const rearrange = () => {
    if (!designId || !userId || !itemCount) return;
    useAiPanelStore.getState().requestPlacement({ kind: 'rearrange', designId, userId, arrangeVariant: 'different' });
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
  const backAction = view !== 'home' ? { label: t('editor.aiPanel.back'), onClick: () => { show('home'); setBackFocus((n) => n + 1); } } : undefined;
  const body = <div ref={content} data-testid="ai-panel" onKeyDown={trap} className={`flex min-h-0 flex-col overflow-hidden font-sans text-ink-950 h-full`}>
    <AiPanelHero compact={compact} plain logo={<MascotAvatar size={32} className="ml-1" />} titleVisible={wide} headingId="ai-panel-heading" title={t('editor.aiPanel.title')}
      back={wide ? backAction : undefined}
      close={wide ? { label: t('common.close'), onClick: onClose, ref: close } : undefined}
      home={{ title: t('editor.aiPanel.homeTitle'), subtitle: t('editor.aiPanel.subtitle') }} />
    <ProposalStrip />
    <div hidden={view === 'proposal'} className="min-h-0 flex-1">
      <Assistant key={`${userId ?? 'guest'}:${designId ?? ''}`} designId={designId ?? undefined} panel={{
        view: view === 'home' ? 'home' : 'chat', active: view !== 'proposal', onChat: () => show('chat'), onHome: () => show('home'), actions,
        home: ({ sendPrompt, disabled }) => <div className="space-y-4 p-4">
          <div className="grid grid-cols-2 gap-3">
            <button type="button" data-ai-home-first className={`col-span-2 flex min-h-32 items-center gap-4 rounded-xl bg-emerald-600 p-5 text-left text-ink-50 hover:bg-emerald-500 ${focus}`} onClick={() => show('proposal')}><span className="flex-1"><strong className="block text-lg">{t('editor.aiPanel.design')}</strong><span className="mt-2 block text-xs leading-5 text-emerald-100">{t('editor.aiPanel.designHint')}</span>{allowanceLeft !== undefined && <span data-testid="ai-panel-allowance" className="mt-1 block text-xs font-semibold text-emerald-100">{t('editor.ai.allowance', { n: allowanceLeft })}</span>}</span><House className="size-10 shrink-0" aria-hidden /></button>
            <button type="button" disabled={!itemCount || !userId} aria-describedby={!itemCount ? 'ai-panel-empty-hint' : undefined} className={`flex min-h-36 flex-col items-start justify-between gap-3 rounded-xl border border-ink-200 bg-ink-50 p-4 text-left hover:bg-ink-100 disabled:cursor-not-allowed disabled:opacity-60 ${focus}`} onClick={rearrange}><LayoutGrid className="size-7 text-accent-600" aria-hidden /><span><strong className="block text-sm">{t('editor.aiPanel.rearrange')}</strong><span className="mt-1 block text-xs leading-5 text-ink-700">{t('editor.aiPanel.rearrangeHint')}</span></span></button>
            <button type="button" className={`flex min-h-36 flex-col items-start justify-between gap-3 rounded-xl bg-ink-950 p-4 text-left text-ink-50 hover:bg-ink-900 ${focus}`} onClick={() => show('chat')}><Search className="size-7 text-copper-100" aria-hidden /><span><strong className="block text-sm">{t('editor.aiPanel.chat')}</strong><span className="mt-1 block text-xs leading-5 text-ink-200">{t('editor.aiPanel.chatHint')}</span></span></button>
          </div>
          {!itemCount && <p id="ai-panel-empty-hint" className="text-xs text-ink-700">{t('editor.aiPanel.emptyRoom')}</p>}
          <div className="flex flex-wrap gap-2">{['chair', 'fit', 'budget'].map((key) => <button key={key} type="button" disabled={disabled} onClick={() => sendPrompt(t(`editor.aiPanel.suggestions.${key}`))} className={`inline-flex min-h-11 items-center gap-2 rounded-full border border-ink-200 bg-ink-50 px-3 text-left text-xs hover:bg-ink-100 ${focus}`}><ArrowUpRight className="size-4 shrink-0 text-copper-600" aria-hidden />{t(`editor.aiPanel.suggestions.${key}`)}</button>)}</div>
        </div>,
      }} />
    </div>
    {view === 'proposal' && <div className="min-h-0 flex-1 overflow-y-auto p-4 pt-1 md:pt-4 [--review-pad:1rem]">{wide && userRequest && phase === 'review' && <p data-testid="ai-user-bubble" className="mb-4 ml-8 rounded-2xl bg-ink-100 px-4 py-3 text-sm leading-5 text-ink-950">{userRequest}</p>}<DesignAlternativesPanel /><AiSheetContent onClose={onClose} /></div>}
  </div>;
  // On phones the sheet itself carries the copper -> sage surface, edge to edge (no white frame around a copper box).
  if (!wide) return <Sheet title={t('editor.aiPanel.title')} titleIcon={<MascotAvatar size={32} className="ml-1" />} onClose={onClose} fillHeight expandable back={backAction}>{body}</Sheet>;
  return createPortal(<dialog ref={dialog} aria-labelledby="ai-panel-heading" aria-modal="true" onCancel={(event) => { event.preventDefault(); onClose(); }} className="fixed inset-y-3 left-auto right-3 m-0 h-[calc(100dvh-1.5rem)] max-h-none w-[420px] max-w-[calc(100vw-1.5rem)] overflow-hidden rounded-2xl border border-ink-200 bg-ink-50 p-0 text-ink-950 shadow-lg backdrop:bg-ink-950/20">{body}</dialog>, document.body);
}
