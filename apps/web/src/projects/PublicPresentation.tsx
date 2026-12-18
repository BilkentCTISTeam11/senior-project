import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useQueryClient } from '@tanstack/react-query';
import { isApiError } from '../api/client';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card, SectionLabel } from '../components/ui/Card';
import { Field, TextArea } from '../components/ui/Field';
import { toErrorText } from '../lib/errorText';
import { PresentationBody } from './PresentationCard';
import { useRespondToPresentation, type PresentationItem, type PresentationResponseKind, type PublicPresentation as Presentation } from './projects.api';

/**
 * PRO-V1-5 (D6, D7): the latest presentation on the client's link. The client approves an item, asks for a change, or writes a
 * comment; every answer is kept, and the latest approval or change request is the item's status.
 */
/** D7: the client's display name is kept in this browser, so a reload or the next version does not ask for it again. */
export const AUTHOR_NAME_KEY = 'keyif.presentation.authorName';
function readAuthorName(): string {
  try {
    return window.localStorage.getItem(AUTHOR_NAME_KEY) ?? '';
  } catch {
    return '';
  }
}
function writeAuthorName(value: string) {
  try {
    if (value.trim()) window.localStorage.setItem(AUTHOR_NAME_KEY, value);
    else window.localStorage.removeItem(AUTHOR_NAME_KEY);
  } catch {
    // Private mode or storage disabled: the name simply is not remembered.
  }
}

export function PublicPresentation({ token, presentation }: { token: string; presentation: Presentation }) {
  const { t, i18n } = useTranslation();
  const [authorName, setAuthorName] = useState(readAuthorName);
  const changeName = (value: string) => {
    setAuthorName(value);
    writeAuthorName(value);
  };
  return (
    <Card className="p-4" data-testid="public-presentation">
      <SectionLabel>{t('projects.presentation.title')}</SectionLabel>
      <h2 className="mt-1 text-lg font-semibold">{presentation.title}</h2>
      <p className="text-xs text-ink-500">
        {t('projects.presentation.publicMeta', {
          version: presentation.version,
          place: [presentation.setName, presentation.homeName].filter(Boolean).join(' · '),
          date: new Date(presentation.publishedAt).toLocaleDateString(i18n.language),
        })}
      </p>
      <p className="mt-3 text-sm text-ink-500">{t('projects.presentation.publicHint')}</p>
      <div className="mt-3 max-w-xs">
        <Field label={t('projects.presentation.yourName')} value={authorName} maxLength={80} onChange={(e) => changeName(e.target.value)} />
      </div>
      <PresentationBody
        presentation={presentation}
        renderItemActions={(item) => <ItemActions token={token} version={presentation.version} item={item} authorName={authorName} />}
      />
    </Card>
  );
}

function ItemActions({ token, version, item, authorName }: { token: string; version: number; item: PresentationItem; authorName: string }) {
  const { t } = useTranslation();
  const qc = useQueryClient();
  const respond = useRespondToPresentation(token);
  const [writing, setWriting] = useState<Exclude<PresentationResponseKind, 'APPROVED'> | null>(null);
  const [text, setText] = useState('');
  const send = (kind: PresentationResponseKind, body?: string) =>
    respond.mutate(
      { version, itemKey: item.key, kind, body: body?.trim() || undefined, authorName: authorName.trim() || undefined },
      {
        onSuccess: () => {
          setWriting(null);
          setText('');
        },
        // A newer version replaced this one: show it.
        onError: (e) => {
          if (isApiError(e) && e.code === 'PRESENTATION_SUPERSEDED') void qc.invalidateQueries({ queryKey: ['public-project', token] });
        },
      },
    );
  const name = item.name;
  return (
    <div className="mt-2 space-y-2 border-t border-ink-100 pt-2">
      <div className="flex flex-wrap gap-2">
        <Button
          size="sm"
          variant={item.status === 'APPROVED' ? 'primary' : 'secondary'}
          disabled={respond.isPending || item.status === 'APPROVED'}
          onClick={() => send('APPROVED')}
          aria-label={t('projects.presentation.approveItem', { name })}
        >
          {t('projects.presentation.approve')}
        </Button>
        <Button size="sm" variant="secondary" disabled={respond.isPending} onClick={() => setWriting('CHANGES_REQUESTED')} aria-label={t('projects.presentation.requestChangeItem', { name })}>
          {t('projects.presentation.requestChange')}
        </Button>
        <Button size="sm" variant="ghost" disabled={respond.isPending} onClick={() => setWriting('COMMENT')} aria-label={t('projects.presentation.commentItem', { name })}>
          {t('projects.presentation.comment')}
        </Button>
      </div>
      {writing && (
        <div className="space-y-2">
          <TextArea
            label={writing === 'COMMENT' ? t('projects.presentation.commentLabel') : t('projects.presentation.changeLabel')}
            value={text}
            maxLength={1000}
            onChange={(e) => setText(e.target.value)}
          />
          <div className="flex gap-2">
            <Button size="sm" loading={respond.isPending} disabled={respond.isPending || (writing === 'COMMENT' && !text.trim())} onClick={() => send(writing, text)}>
              {t('projects.presentation.send')}
            </Button>
            <Button size="sm" variant="ghost" onClick={() => setWriting(null)}>{t('common.cancel')}</Button>
          </div>
        </div>
      )}
      {respond.isError && (
        <Alert tone="danger">
          {isApiError(respond.error) && respond.error.code === 'PRESENTATION_SUPERSEDED'
            ? t('projects.presentation.superseded')
            : toErrorText(t, respond.error, 'projects.presentation')}
        </Alert>
      )}
    </div>
  );
}
