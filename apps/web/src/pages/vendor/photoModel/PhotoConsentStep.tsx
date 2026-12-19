import { type ReactNode, useState } from 'react';
import { Alert } from '../../../components/ui/Alert';
import { Button } from '../../../components/ui/Button';
import { Markdown } from '../../../lib/markdown';
import { type ConsentText, type PhotoConsentState } from '../../../vendor/photoConsent';
import { usePhotoModelText } from './photoModelText';

/**
 * OC-10a part 11 (spec D3; the phone's `ConsentCard` is the reference): the consent for product photos, before the
 * first upload. The text is the legal package's document, rendered as it is hashed (OC-00 rule 13): this component
 * words nothing of the consent itself. Around it: a note while the text is a draft, a checkbox, and grant and decline
 * as two equal buttons.
 *
 * `unreleased` (the server cannot take a grant of this text yet) and `off` are states of the feature, not errors: one
 * calm sentence, no button. `granted` is one line.
 */
export function PhotoConsentStep({
  state,
  consent,
  again = false,
  busy,
  error,
  onGrant,
}: {
  state: PhotoConsentState;
  /** The text to show while `state` is `ask`. */
  consent: ConsentText | null;
  /** The server refused a grant the person had given: the step says why it asks again. */
  again?: boolean;
  busy: boolean;
  /** A failed grant, already as a sentence. */
  error: string | null;
  onGrant: (shown: ConsentText) => void;
}) {
  const text = usePhotoModelText();
  const [checked, setChecked] = useState(false);
  // A decline lives on this page only: nothing is stored, and the text can be opened again.
  const [declined, setDeclined] = useState(false);
  const title = text('consent.title');

  if (state === 'loading') return null;
  const frame = (children: ReactNode) => (
    <section aria-label={title ?? undefined} data-testid="photo-consent" data-consent-state={state} className="space-y-3 rounded-[14px] border border-ink-200 bg-white p-4 sm:p-5">
      {title && <h2 className="text-lg font-semibold text-ink-950">{title}</h2>}
      {children}
    </section>
  );

  if (state === 'granted') return frame(<p className="text-sm text-ink-700">{text('consent.granted')}</p>);
  if (state === 'unreleased' || state === 'off' || !consent) {
    return frame(<p role="status" className="text-sm text-ink-700">{text(state === 'off' ? 'consent.off' : 'consent.unreleased')}</p>);
  }
  if (declined) {
    return frame(
      <>
        <p className="text-sm text-ink-700">{text('consent.declined')}</p>
        <Button variant="secondary" className="min-h-11" onClick={() => setDeclined(false)}>
          {text('consent.showAgain')}
        </Button>
      </>,
    );
  }
  return frame(
    <>
      {again && (
        <p role="status" data-testid="photo-consent-again" className="text-sm font-semibold text-ink-950">
          {text('consent.again')}
        </p>
      )}
      <p className="text-sm text-ink-700">{text('consent.intro')}</p>
      {consent.draft && (
        <p data-testid="photo-consent-draft" className="rounded-[10px] bg-ink-100 px-3 py-2 text-sm text-ink-700">
          {text('consent.draft')}
        </p>
      )}
      {/* The document, as it is: its language is its own, which can differ from the page's. */}
      <div lang={consent.locale} data-testid="photo-consent-text" tabIndex={0} className="max-h-[50vh] overflow-y-auto rounded-[10px] border border-ink-200 p-3 [overflow-wrap:anywhere]">
        <Markdown source={consent.markdown} />
      </div>
      <label className="flex min-h-11 items-center gap-3 text-sm text-ink-950">
        <input type="checkbox" className="size-5 shrink-0 accent-emerald-500" checked={checked} disabled={busy} onChange={(event) => setChecked(event.target.checked)} />
        <span>{text('consent.checkbox')}</span>
      </label>
      {error && <Alert tone="danger">{error}</Alert>}
      {/* Two equal choices: the same look, the same size, side by side. */}
      <div className="grid gap-2 sm:grid-cols-2">
        <Button variant="secondary" className="min-h-11" disabled={!checked} loading={busy} onClick={() => onGrant(consent)}>
          {text('consent.grant')}
        </Button>
        <Button variant="secondary" className="min-h-11" disabled={busy} onClick={() => setDeclined(true)}>
          {text('consent.decline')}
        </Button>
      </div>
    </>,
  );
}
