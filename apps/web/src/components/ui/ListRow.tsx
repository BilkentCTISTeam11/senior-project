import { ChevronRight } from 'lucide-react';
import { type ReactNode } from 'react';
import { Link } from 'react-router';
import { cn } from '../../lib/cn';

export interface ListRowProps {
  title: string;
  meta?: string;
  icon?: ReactNode;
  to?: string;
  /** State to pass to the target route (react-router). */
  state?: Record<string, unknown>;
  onClick?: () => void;
  className?: string;
  /** Hide the chevron (informational rows). */
  plain?: boolean;
}

/** Figma symbol "ListRow": 72px row with leading icon, title, trailing meta + chevron. Used in Profile (18). */
export function ListRow({ title, meta, icon, to, state, onClick, className, plain }: ListRowProps) {
  const body = (
    <>
      {icon && (
        <span className="flex size-9 shrink-0 items-center justify-center rounded-lg bg-emerald-100 text-emerald-600">
          {icon}
        </span>
      )}
      <span className="flex-1 text-[15px] font-medium text-ink-950">{title}</span>
      {meta && <span className="text-sm text-ink-500">{meta}</span>}
      {!plain && <ChevronRight className="size-4 text-ink-300" aria-hidden />}
    </>
  );
  const cls = cn(
    'flex min-h-14 w-full items-center gap-3 px-4 text-left',
    (to || onClick) && 'hover:bg-ink-100 active:bg-ink-200',
    className,
  );
  if (to)
    return (
      <Link to={to} state={state} className={cls}>
        {body}
      </Link>
    );
  if (onClick)
    return (
      <button type="button" onClick={onClick} className={cls}>
        {body}
      </button>
    );
  return <div className={cls}>{body}</div>;
}

export function ListGroup({ children, className }: { children: ReactNode; className?: string }) {
  return (
    <div
      className={cn(
        'divide-y divide-ink-200 rounded-xl border border-ink-200 bg-ink-50',
        className,
      )}
    >
      {children}
    </div>
  );
}
