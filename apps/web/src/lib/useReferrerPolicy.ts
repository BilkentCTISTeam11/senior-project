import { useEffect } from 'react';

export function useReferrerPolicy() {
  useEffect(() => {
    const existing = document.querySelector<HTMLMetaElement>('meta[name="referrer"]');
    const meta = existing ?? document.createElement('meta');
    const previous = meta.getAttribute('content');
    meta.name = 'referrer';
    meta.content = 'strict-origin';
    if (!existing) document.head.append(meta);
    return () => {
      if (!existing) meta.remove();
      else if (previous === null) meta.removeAttribute('content');
      else meta.content = previous;
    };
  }, []);
}
