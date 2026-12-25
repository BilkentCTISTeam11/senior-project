import { Trash2 } from 'lucide-react';
import { Fragment, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card, SectionLabel } from '../components/ui/Card';
import { toErrorText } from '../lib/errorText';
import { renderBatches, useDeleteProjectRender, useProjectRenders, type ProjectRender, type RenderBatch } from './projectRenders.api';
import type { ProjectDetail } from './projects.api';

const SCOPE = 'projects.renders';

/**
 * PRO-V1-7b (docs/tasks/pro/PRO-V1-7b-batch-render.md): the renders stored in this project. Without any, the card shows only where a batch
 * can be made: the server stores them, cameras can be saved, and this build has the Render view.
 */
export function RendersCard({ project }: { project: ProjectDetail }) {
  const { t } = useTranslation();
  const list = useProjectRenders(project);
  const root = useRef<HTMLDivElement>(null);
  const canMake = Boolean(project.features?.projectRenders && project.features.savedCameras) && import.meta.env.VITE_RENDER === 'true';
  if (!list.data?.length && !list.isError && !(canMake && list.data)) return null;
  return (
    <Card className="p-4" data-testid="project-renders">
      <div ref={root} role="group" aria-label={t(`${SCOPE}.title`)} tabIndex={-1} className="outline-none">
        <SectionLabel>{t(`${SCOPE}.title`)}</SectionLabel>
        <p className="mt-1 text-sm text-ink-500">{t(`${SCOPE}.hint`)}</p>
        {list.isError && (
          <Alert tone="danger" className="mt-3">
            {t(`${SCOPE}.loadFailed`)}
            <Button size="sm" variant="secondary" className="ml-2" onClick={() => void list.refetch()}>{t('projects.retry')}</Button>
          </Alert>
        )}
        {list.data?.length === 0 && <p className="mt-3 text-sm text-ink-500">{t(`${SCOPE}.empty`)}</p>}
        {renderBatches(list.data ?? []).map((batch) => (
          <section key={batch.key} className="mt-4" data-testid="render-batch">
            <BatchHeading batch={batch} />
            {/* Dense: the question below a picture takes a whole row, and the next picture fills the place it leaves. */}
            <ul aria-label={batch.designName} className="mt-2 grid grid-flow-row-dense grid-cols-2 gap-3 sm:grid-cols-3">
              {batch.renders.map((r) => <RenderItem key={r.id} projectId={project.id} render={r} onDeleted={() => root.current?.focus()} />)}
            </ul>
          </section>
        ))}
        {/* As under a presentation: the pictures may show credited catalogue models and photos (CC BY). */}
        {list.data && list.data.length > 0 && <Link className="mt-3 block w-fit py-1 text-xs text-ink-500 underline" to="/credits">{t('credits.title')}</Link>}
      </div>
    </Card>
  );
}

export function BatchHeading({ batch }: { batch: RenderBatch }) {
  const { i18n } = useTranslation();
  return (
    <h3 className="break-words text-sm font-semibold">
      {batch.designName} <span className="font-normal text-ink-500">· {new Date(batch.createdAt).toLocaleDateString(i18n.language)}</span>
    </h3>
  );
}

function RenderItem({ projectId, render: r, onDeleted }: { projectId: string; render: ProjectRender; onDeleted: () => void }) {
  const { t } = useTranslation();
  const remove = useDeleteProjectRender(projectId);
  const [confirming, setConfirming] = useState(false);
  const bin = useRef<HTMLButtonElement>(null);
  // `mutateAsync`: the callbacks of `mutate` do not run once the picture is gone from the list.
  const erase = () => void remove.mutateAsync(r.id).then(onDeleted, () => undefined);
  const keep = () => {
    setConfirming(false);
    bin.current?.focus();
  };
  return (
    <Fragment>
      <li className="min-w-0" data-testid={`project-render-${r.id}`}>
        <a href={r.url} target="_blank" rel="noreferrer" aria-label={t(`${SCOPE}.openNamed`, { name: r.name })} className="block">
          <img src={r.thumbUrl} alt="" loading="lazy" className="aspect-[4/3] w-full rounded-lg border border-ink-200 bg-ink-100 object-contain" />
          <span className="mt-1 block text-sm font-semibold text-emerald-700">{t(`${SCOPE}.open`)}</span>
        </a>
        <div className="flex items-start justify-between gap-1">
          <p className="min-w-0 break-words text-sm">{r.name}</p>
          <Button size="sm" variant="ghost" ref={bin} aria-label={t(`${SCOPE}.deleteNamed`, { name: r.name })} onClick={() => setConfirming(true)}>
            <Trash2 className="size-4" aria-hidden />
          </Button>
        </div>
      </li>
      {confirming && (
        <li className="col-span-full">
          <Alert tone="danger">
            <p>{t(`${SCOPE}.deleteConfirm`, { name: r.name })}</p>
            {remove.isError && <p className="mt-1 font-semibold">{toErrorText(t, remove.error, SCOPE)}</p>}
            <div className="mt-2 flex gap-2">
              <Button size="sm" variant="danger" loading={remove.isPending} onClick={erase}>{t('common.delete')}</Button>
              <Button size="sm" variant="secondary" onClick={keep}>{t('common.cancel')}</Button>
            </div>
          </Alert>
        </li>
      )}
    </Fragment>
  );
}
