import { ChevronLeft } from 'lucide-react';
import { type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';

interface Props {
  title: string;
  back?: boolean | string;
  actions?: ReactNode;
}

/** Figma symbol "AppBar": 56px bar with back chevron + title (screens 26, 15, 27…). */
export function PageHeader({ title, back, actions }: Props) {
  const navigate = useNavigate();
  const { t } = useTranslation();
  return (
    <div className="mb-4 flex h-12 items-center gap-2">
      {back && (
        <button
          type="button"
          onClick={() => (typeof back === 'string' ? navigate(back) : navigate(-1))}
          aria-label={t('common.back')}
          className="-ml-2 flex size-10 items-center justify-center rounded-full hover:bg-ink-100"
        >
          <ChevronLeft className="size-5" />
        </button>
      )}
      <h1 className="flex-1 text-lg font-semibold tracking-tight">{title}</h1>
      {actions}
    </div>
  );
}
