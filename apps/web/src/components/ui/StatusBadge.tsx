import { cn } from '../../lib/cn';

export type AccountStatus = 'PENDING' | 'APPROVED' | 'REJECTED' | 'SUSPENDED';

const tones: Record<AccountStatus, string> = {
  PENDING: 'bg-copper-100 text-copper-600',
  APPROVED: 'bg-emerald-100 text-emerald-600',
  REJECTED: 'bg-danger-600/10 text-danger-600',
  SUSPENDED: 'bg-danger-600/10 text-danger-600',
};

/** Figma symbol "Status Badge": vendor account status pill (Pending/Approved/Rejected/Suspended). */
export function StatusBadge({
  status,
  label,
  className,
}: {
  status: AccountStatus;
  label: string;
  className?: string;
}) {
  return (
    <span
      className={cn(
        'inline-flex h-7 items-center rounded-full px-3 text-xs font-semibold',
        tones[status],
        className,
      )}
    >
      {label}
    </span>
  );
}
