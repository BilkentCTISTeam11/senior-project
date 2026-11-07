import { useTranslation } from 'react-i18next';
import { isApiError } from '../../api/client';
import { apiErrorMessage } from '../components/apiErrorMessage';
import { reasonText } from '../modular.logic';

const asStrings = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

/** A refused modular write in words: the code's text plus its reasons (payload, status) or the presets it would break. */
export function ModularError({ error, hideReasons = false }: { error: unknown; hideReasons?: boolean }) {
  const { t } = useTranslation();
  const message = apiErrorMessage(t, error);
  if (!message) return null;
  const details = isApiError(error) && typeof error.details === 'object' && error.details !== null ? (error.details as Record<string, unknown>) : {};
  const reasons = hideReasons ? [] : asStrings(details.reasons);
  const presets = asStrings(details.presets);
  return (
    <div role="alert" className="space-y-1 text-sm text-danger-600">
      <p>{message}</p>
      {presets.length > 0 && <p>{t('admin.modular.coveragePresets', { presets: presets.join(', ') })}</p>}
      {reasons.length > 0 && (
        <ul className="list-disc pl-5">
          {reasons.map((r) => (
            <li key={r}>{reasonText(t, r)}</li>
          ))}
        </ul>
      )}
    </div>
  );
}
