import { ArrowLeft, Sparkles, X } from 'lucide-react';
import type { ReactNode, Ref } from 'react';

/** 44 px hit area with a lighter 36 px glass disc; the focus ring hugs the disc so it never reads as a thick green circle. */
export const aiPanelIconButton = 'group inline-flex size-11 shrink-0 items-center justify-center rounded-full text-ink-950 focus-visible:outline-none';
export const aiPanelIconDisc = 'ai-glass-disc flex size-9 items-center justify-center rounded-full border border-white/70 bg-white/60 shadow-xs backdrop-blur-sm transition-colors group-hover:bg-white group-focus-visible:ring-2 group-focus-visible:ring-emerald-600 group-focus-visible:ring-offset-1 group-focus-visible:ring-offset-white';

/** User-requested textured render of the same sofa, plant, lamp and window composition. */
export function RoomIllustration({ className }: { className: string }) {
  return <img aria-hidden="true" alt="" src="/images/assistant-room.webp" width={560} height={420} draggable={false}
    className={`pointer-events-none aspect-[4/3] shrink-0 select-none object-contain object-right-bottom ${className}`} />;
}

/** A 36 px glass icon button, shared by the hero's back, close and full-page controls. */
export function AiPanelIconButton({ children, ...rest }: { children: ReactNode; 'aria-label': string; onClick: () => void; buttonRef?: Ref<HTMLButtonElement> }) {
  const { buttonRef, ...props } = rest;
  return <button ref={buttonRef} type="button" className={aiPanelIconButton} {...props}><span className={aiPanelIconDisc}>{children}</span></button>;
}

/** The copper -> sage hero of the Renoda AI surfaces. It must sit inside an element with the `ai-panel-shell` class. */
export function AiPanelHero({ compact, plain = false, logo, titleVisible, headingId, heading: Heading = 'h2', title, back, close, endActions, home }: {
  compact: boolean;
  /** Editor panel: only the "Renoda AI" text and the functional buttons (no icon tile, illustration or intro text). */
  plain?: boolean;
  /** Replaceable logo slot before the title (plain mode). Empty until the brand logo exists. */
  logo?: ReactNode;
  /** Show the icon and title in the hero; otherwise the heading stays for screen readers only. */
  titleVisible: boolean;
  headingId: string;
  heading?: 'h1' | 'h2';
  title: string;
  back?: { label: string; onClick: () => void };
  close?: { label: string; onClick: () => void; ref?: Ref<HTMLButtonElement> };
  /** Extra controls placed before the close button, e.g. an "open full page" link. */
  endActions?: ReactNode;
  /** Large headline and subtitle of the non-compact hero. */
  home?: { title: string; subtitle: string };
}) {
  if (plain && !titleVisible && !back && !close && !endActions) return <header className="ai-panel-hero relative shrink-0"><Heading id={headingId} className="sr-only">{title}</Heading></header>;
  return <header className="ai-panel-hero relative shrink-0 overflow-hidden">
    <div className={`relative z-10 flex items-center gap-2 px-3 ${plain ? 'min-h-11 py-0' : compact ? 'min-h-[4.5rem] py-2 [@media(max-height:520px)]:min-h-14 [@media(max-height:520px)]:py-1' : 'pt-3'}`}>
      {back && <AiPanelIconButton aria-label={back.label} onClick={back.onClick}><ArrowLeft className="size-5" aria-hidden /></AiPanelIconButton>}
      {plain && logo}
      {titleVisible && !plain && <span className="ml-1 flex size-10 shrink-0 items-center justify-center rounded-xl bg-emerald-600 text-ink-50 shadow-sm ring-1 ring-white/40"><Sparkles className="size-5" aria-hidden /></span>}
      <Heading id={headingId} className={titleVisible ? `min-w-0 flex-1 truncate pl-1 ${plain ? 'text-[17px] font-bold' : 'text-sm font-semibold'}` : 'sr-only'}>{title}</Heading>
      {!titleVisible && <span className="flex-1" aria-hidden />}
      {compact && !plain && <RoomIllustration className="w-[5.5rem] opacity-90 [@media(max-height:520px)]:hidden" />}
      {endActions}
      {close && <AiPanelIconButton buttonRef={close.ref} aria-label={close.label} onClick={close.onClick}><X className="size-5" aria-hidden /></AiPanelIconButton>}
    </div>
    {!compact && !plain && home && <div className={`relative z-10 grid grid-cols-[minmax(0,1fr)_auto] items-end gap-x-2 pl-5 pr-3 pt-2`}>
      <div className="pb-5"><p className="font-display text-[22px] font-bold leading-[1.05] tracking-[-0.025em] [font-optical-sizing:auto] [text-wrap:balance] sm:text-[30px]">{home.title}</p><p className="mt-2 text-xs leading-5 text-ink-900">{home.subtitle}</p></div>
      <RoomIllustration className="w-24 min-[340px]:w-36 sm:w-44" />
    </div>}
  </header>;
}
