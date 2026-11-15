import { useTranslation } from 'react-i18next';
import { AdminCard } from '../../../admin/components/AdminCard';
import { AdminWrite } from '../../../admin/components/AdminWrite';
import { type AdminReviewHold, useReleaseHold } from '../../../admin/products.api';
import { adminButton } from '../../../admin/styles';
import { Button } from '../../../components/ui/Button';
import { toErrorText } from '../../../lib/errorText';

const STATES = ['HELD', 'WATCH', 'RELEASED', 'INACTIVE'] as const;
const RELEASES = ['ADMIN_PULLED_IN', 'ADMIN_DECIDED'] as const;
const member = <T extends string>(list: readonly T[], value: unknown): T | null =>
  typeof value === 'string' && (list as readonly string[]).includes(value) ? (value as T) : null;

/**
 * OC-11 A: the score gate's box on a version's review page, shown only when its lineage was ever held: the state (held,
 * would have been held in watch mode, ended, or held while the gate is off), the rule's inputs (both scores, the flaws that
 * counted, the rule version) and, for a held scan in review, "Pull into review". A hold is not a decision: approving or
 * rejecting from this page ends it too.
 */
export function ReviewHoldCard({ assetId, status, hold }: { assetId: string; status: string; hold: AdminReviewHold | null | undefined }) {
  return hold ? <HoldBox assetId={assetId} status={status} hold={hold} /> : null;
}

function HoldBox({ assetId, status, hold }: { assetId: string; status: string; hold: AdminReviewHold }) {
  const { t } = useTranslation();
  const release = useReleaseHold();
  const state = member(STATES, hold.state);
  const reason = member(RELEASES, hold.releaseReason);
  const flaws = hold.flaws.map((code) => t(`admin.models.ai.flaw.${code}`, { defaultValue: code })).join(', ');
  return (
    <AdminCard title={state ? t(`admin.models.hold.state.${state}`) : hold.state}>
      <ul className="space-y-1.5 text-[13px] text-ink-700" data-testid="review-hold">
        {state === 'RELEASED' && reason && <li>{t(`admin.models.hold.released.${reason}`)}</li>}
        <li>
          {hold.confirmScore === null
            ? t('admin.models.hold.score', { score: hold.score })
            : t('admin.models.hold.scores', { score: hold.score, confirm: hold.confirmScore })}
        </li>
        <li>{t('admin.models.hold.flaws', { flaws: flaws || '—' })}</li>
        <li className="text-xs text-ink-500">{t('admin.models.hold.rule', { rule: hold.ruleVersion })}</li>
      </ul>
      {state === 'HELD' && status === 'ADMIN_REVIEW' && (
        <div className="mt-3 space-y-2">
          <AdminWrite>
            <Button variant="secondary" className={adminButton.secondary} loading={release.isPending} onClick={() => release.mutate({ id: assetId })}>
              {t('admin.models.hold.pullIn')}
            </Button>
          </AdminWrite>
          <p className="text-xs text-ink-500">{t('admin.models.hold.pullInHint')}</p>
          {release.isError && (
            <p role="alert" className="text-sm text-danger-600">
              {toErrorText(t, release.error, 'admin.models.hold')}
            </p>
          )}
        </div>
      )}
    </AdminCard>
  );
}
