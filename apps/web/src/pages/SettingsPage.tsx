import { Bell, Globe, KeyRound, Trash2 } from 'lucide-react';
import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useNavigate } from 'react-router';
import { Alert } from '../components/ui/Alert';
import { ListGroup, ListRow } from '../components/ui/ListRow';
import { useUpdateMe } from '../auth/auth.api';

/**
 * Screen 19 — Settings [FR-ACC-04/06/09 · NFR-LOC-01 · NFR-LEG-01]. Language switches the UI
 * locale; account deletion leads to a support note.
 */
export function SettingsPage() {
  const { t, i18n } = useTranslation();
  const navigate = useNavigate();
  const [deleteNote, setDeleteNote] = useState(false);
  const updateMe = useUpdateMe();
  const lang = i18n.resolvedLanguage?.startsWith('en') ? 'en' : 'tr';
  const changeLanguage = () => {
    const next = lang === 'tr' ? 'en' : 'tr';
    void i18n.changeLanguage(next);
    updateMe.mutate({ locale: next });
  };

  return (
    <div className="mx-auto max-w-[400px] space-y-4 md:pt-10">
      <h1 className="text-xl font-semibold tracking-tight">{t('settings.title')}</h1>
      <ListGroup>
        <ListRow
          icon={<Globe className="size-4" />}
          title={t('settings.language')}
          meta={t(`settings.languages.${lang}`)}
          onClick={changeLanguage}
        />
        <ListRow
          icon={<Bell className="size-4" />}
          title={t('settings.notifications')}
          to="/notifications"
        />
        <ListRow
          icon={<KeyRound className="size-4" />}
          title={t('settings.changePassword')}
          onClick={() => navigate('/settings/password')}
        />
        <ListRow
          icon={<Trash2 className="size-4" />}
          title={t('settings.deleteAccount')}
          onClick={() => setDeleteNote(true)}
        />
      </ListGroup>
      {deleteNote && <Alert tone="info">{t('settings.deleteAccountNote')}</Alert>}
    </div>
  );
}
