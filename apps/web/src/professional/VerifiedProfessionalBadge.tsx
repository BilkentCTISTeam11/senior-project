import { BadgeCheck } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { cn } from '../lib/cn';

/**
 * PRO-V1-1: the verified-professional badge. Shown only for an admin-approved profile (`verifiedProfessional`), never for
 * a plan. The wording is neutral on purpose: "İç mimar" is a regulated title (docs/strategy/02 §3).
 */
export function VerifiedProfessionalBadge({ className, compact = false }: { className?: string; compact?: boolean }) {
  const { t } = useTranslation();
  const label = t('professional.badge');
  return (
    <span
      className={cn('inline-flex items-center gap-1 rounded-full bg-emerald-50 px-2 py-0.5 text-[11px] font-semibold text-emerald-700 ring-1 ring-emerald-200', className)}
      title={label}
    >
      <BadgeCheck className="size-3.5 shrink-0" aria-hidden />
      {compact ? <span className="sr-only">{label}</span> : label}
    </span>
  );
}
