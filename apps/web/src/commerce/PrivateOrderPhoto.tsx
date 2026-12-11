import { useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { apiBlob, type RequestOptions } from '../api/client';

type Scope = NonNullable<RequestOptions['principalScope']>;

export function PrivateOrderPhoto({ path, id, vendorId, alt, errorText }: Scope & { path: string; alt: string; errorText: string }) {
  const { t } = useTranslation();
  const [image, setImage] = useState<string | null>(null);
  const [failed, setFailed] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    let url: string | undefined;
    void apiBlob(path, { signal: controller.signal, cache: 'no-store', principalScope: { id, vendorId } })
      .then((blob) => {
        if (controller.signal.aborted) return;
        if (blob.type !== 'image/jpeg') throw new Error('Unexpected order photo type');
        url = URL.createObjectURL(blob);
        setImage(url);
      })
      .catch(() => { if (!controller.signal.aborted) setFailed(true); });
    return () => {
      controller.abort();
      if (url) URL.revokeObjectURL(url);
    };
  }, [path, id, vendorId]);

  if (failed) return <p role="alert">{errorText}</p>;
  if (!image) return <p role="status">{t('common.loading')}</p>;
  return <img className="max-h-72 max-w-full rounded-lg object-contain" src={image} alt={alt} onError={() => setFailed(true)} />;
}
