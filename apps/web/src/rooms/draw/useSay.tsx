import { useCallback, useState } from 'react';

/** One polite live region (PRO-V2-14): `say` puts a sentence into it, also the same one twice. The region has to be on the page before the first. */
export function useSay() {
  const [said, setSaid] = useState({ sentence: '', count: 0 });
  const say = useCallback((sentence: string) => setSaid((before) => ({ sentence, count: before.count + 1 })), []);
  // A no-break space at the end makes the same sentence another text, so that it is read again.
  const region = (
    <p role="status" aria-live="polite" data-testid="said" className="sr-only">
      {said.sentence}
      {said.count % 2 === 1 ? '\u00a0' : ''}
    </p>
  );
  return { say, region };
}
