import { useQueryClient } from '@tanstack/react-query';
import { useTranslation } from 'react-i18next';
import { Alert } from '../../components/ui/Alert';
import { Button } from '../../components/ui/Button';
import { useEditorStore } from '../editor.store';
import { designExternalKey } from './externalItems';

/** PRO-V1-8: the owner's rows could not be read, so placed off-platform products have no name and price for now; with a retry. */
export function ExternalLoadFailed() {
  const { t } = useTranslation();
  const queryClient = useQueryClient();
  const designId = useEditorStore((s) => s.designId);
  return (
    <Alert tone="warning" className="mt-3">
      {t('editor.external.loadFailed')}
      <Button size="sm" variant="secondary" className="ml-2" onClick={() => void queryClient.refetchQueries({ queryKey: designExternalKey(designId) })}>{t('projects.retry')}</Button>
    </Alert>
  );
}
