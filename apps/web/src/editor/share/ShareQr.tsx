import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { QrCode } from '../../components/ui/QrCode';
import { downloadBlob } from '../../lib/downloadFile';
import { exportFileName } from '../../lib/fileName';
import { qrPng } from './qrPng';

/** The QR code of a share link that was just created, with its PNG download. */
export function ShareQr({ url, name, onError }: { url: string; name: string; onError: () => void }) {
  const { t } = useTranslation();
  const download = async () => {
    try {
      downloadBlob(exportFileName(name, 'qr', 'png'), await qrPng(url));
    } catch {
      onError();
    }
  };
  return (
    <div className="my-4 flex flex-col items-center gap-2 sm:flex-row sm:items-start sm:gap-4">
      <QrCode value={url} label={t('share.qr.label')} data-testid="share-qr" data-link={url} className="size-44 shrink-0 rounded-lg bg-white" />
      <div className="flex flex-col items-center gap-2 sm:items-start">
        <p className="text-sm text-ink-700">{t('share.qr.hint')}</p>
        <Button variant="secondary" onClick={() => void download()}>
          {t('share.qr.download')}
        </Button>
      </div>
    </div>
  );
}
