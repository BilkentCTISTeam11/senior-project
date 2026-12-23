import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { isApiError } from '../api/client';
import { toErrorText } from '../lib/errorText';
import { useDeleteExternalPhoto, useUploadExternalPhoto } from './externalProducts.api';

export const PHOTO_TYPES = ['image/jpeg', 'image/png', 'image/webp'];
const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
const SCOPE = 'projects.external';

export const photoOk = (file: File) => PHOTO_TYPES.includes(file.type) && file.size <= MAX_PHOTO_BYTES;
/** The same request may succeed later; anything else the server refused stays refused. */
const mayRetry = (error: unknown) => !isApiError(error) || error.statusCode >= 500 || error.statusCode === 429;

/** What happens to a photo after its product was saved. `file` null: the photo is being removed. */
export interface PhotoJob {
  file: File | null;
  failure: { text: string; retry: boolean } | null;
}

/** PRO-V1-8: the photo of a product is sent after the product is saved; a failure keeps the product and can be tried again. */
export function useProductPhotos(projectId: string, onDone?: () => void) {
  const { t } = useTranslation();
  const upload = useUploadExternalPhoto(projectId);
  const removePhoto = useDeleteExternalPhoto(projectId);
  const [photos, setPhotos] = useState<Record<string, PhotoJob>>({});
  const dropPhotoJob = (id: string) => setPhotos(({ [id]: _done, ...rest }) => rest);
  const failPhoto = (id: string, file: File | null, text: string, retry: boolean) => setPhotos((p) => ({ ...p, [id]: { file, failure: { text, retry } } }));
  const runPhoto = async (id: string, file: File | null) => {
    if (file && !photoOk(file)) return failPhoto(id, file, t(`${SCOPE}.photoHint`), false);
    setPhotos((p) => ({ ...p, [id]: { file, failure: null } }));
    try {
      await (file ? upload.mutateAsync({ id, file }) : removePhoto.mutateAsync(id));
      dropPhotoJob(id);
      onDone?.();
    } catch (error) {
      failPhoto(id, file, toErrorText(t, error, SCOPE), mayRetry(error));
    }
  };
  return { photos, runPhoto, dropPhotoJob };
}
