import { ChevronLeft } from 'lucide-react';
import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';

interface Props {
  title: string;
  subtitle?: string;
  subtitleLive?: boolean;
  back?: boolean | string;
  backLabel?: string;
  actions?: ReactNode;
}

/** Figma symbol "AppBar": 56px bar with back chevron + title (screens 26, 15, 27…). */
export function PageHeader({ title, subtitle, subtitleLive, back, backLabel, actions }: Props) {
  const navigate = useNavigate();
  const { t } = useTranslation();
  return (
    <div className="mb-4 flex min-h-12 items-center gap-2">
      {back && (
        <button
          type="button"
          onClick={() => {
            // A fresh tab or deep link has no previous entry in the app (react-router sets idx 0): navigate(-1) would do nothing.
            const idx = (window.history.state as { idx?: number } | null)?.idx;
            if (typeof idx === 'number' && idx > 0) navigate(-1);
            else navigate(typeof back === 'string' ? back : '/', { replace: true });
          }}
          aria-label={t('common.back')}
          className={`mr-1 flex h-10 shrink-0 items-center justify-center rounded-full border border-ink-200 bg-white text-ink-900 shadow-sm transition-colors hover:border-ink-300 hover:bg-ink-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-emerald-500/40 ${backLabel ? 'gap-1 pl-2.5 pr-4' : 'w-10'}`}
        >
          <ChevronLeft className="size-5" aria-hidden />
          {backLabel && <span className="text-sm font-medium">{backLabel}</span>}
        </button>
      )}
      <div className="min-w-0 flex-1">
        <h1 className="text-lg font-semibold tracking-tight">{title}</h1>
        {subtitle && (
          <p
            className="text-sm text-ink-500"
            role={subtitleLive ? 'status' : undefined}
            aria-live={subtitleLive ? 'polite' : undefined}
            aria-atomic={subtitleLive ? 'true' : undefined}
          >
            {subtitle}
          </p>
        )}
      </div>
      {actions}
    </div>
  );
}
