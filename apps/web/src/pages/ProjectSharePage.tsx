import { useEffect } from 'react';
import { useTranslation } from 'react-i18next';
import { Link, useParams } from 'react-router';
import { isApiError } from '../api/client';
import { Alert } from '../components/ui/Alert';
import { Card, SectionLabel } from '../components/ui/Card';
import { useReferrerPolicy } from '../lib/useReferrerPolicy';
import { PublicPresentation } from '../projects/PublicPresentation';
import { usePublicProject } from '../projects/projects.api';

/**
 * PRO-V1-2 (A9): the client's read-only view of a project, without a session. Names, status and design thumbnails only;
 * never the client's contact data. PRO-V1-5: the latest presentation (renders, plan, item list, approvals) comes first when there is one.
 */
export function ProjectSharePage() {
  useReferrerPolicy();
  const { t, i18n } = useTranslation();
  const { token } = useParams();
  const project = usePublicProject(token);
  useEffect(() => {
    const previousTitle = document.title;
    const robots = document.createElement('meta');
    robots.name = 'robots';
    robots.content = 'noindex';
    document.head.append(robots);
    if (project.data) document.title = project.data.name;
    return () => {
      document.title = previousTitle;
      robots.remove();
    };
  }, [project.data]);

  return (
    <main className="mx-auto max-w-3xl space-y-4 p-4 sm:p-6">
      {project.isPending && <p className="text-ink-500">{t('common.loading')}</p>}
      {project.isError && (
        <Alert tone="danger">{isApiError(project.error) && project.error.statusCode === 404 ? t('projects.public.gone') : t('common.error')}</Alert>
      )}
      {project.data && (
        <>
          <header>
            <p className="text-xs font-semibold uppercase tracking-wide text-emerald-600">{t('projects.public.kicker')}</p>
            <h1 className="mt-1 text-xl font-semibold tracking-tight">{project.data.name}</h1>
            <p className="text-sm text-ink-500">
              {t('projects.public.meta', {
                designer: project.data.designerName,
                status: t(`projects.status.${project.data.status}`),
                date: new Date(project.data.updatedAt).toLocaleDateString(i18n.language),
              })}
            </p>
            {/* The pictures below may show credited catalogue models and photos (CC BY): the credits stay within reach. */}
            <Link className="block w-fit py-1 text-xs text-ink-500 underline" to="/credits">
              {t('credits.title')}
            </Link>
          </header>
          {token && project.data.presentation && <PublicPresentation token={token} presentation={project.data.presentation} />}
          {project.data.homes.length === 0 && <p className="text-sm text-ink-500">{t('projects.public.empty')}</p>}
          {project.data.homes.map((h, i) => (
            <Card key={i} className="p-4">
              <SectionLabel>{h.name}</SectionLabel>
              <p className="text-xs text-ink-500">{t('projects.public.rooms', { count: h.spaceCount })}</p>
              <ul className="mt-3 grid gap-3 sm:grid-cols-2">
                {[
                  ...h.designSets.map((s) => ({ name: s.name, meta: t('projects.setMeta', { count: s.memberCount }), thumbnailUrl: s.thumbnailUrl })),
                  ...h.designs.map((d) => ({ name: d.name, meta: d.roomName, thumbnailUrl: d.thumbnailUrl })),
                ].map((d, j) => (
                  <li key={j} className="overflow-hidden rounded-xl border border-ink-200 bg-white">
                    {d.thumbnailUrl ? (
                      <img src={d.thumbnailUrl} alt="" className="aspect-video w-full object-cover" loading="lazy" />
                    ) : (
                      <div className="aspect-video w-full bg-ink-100" aria-hidden />
                    )}
                    <div className="p-3">
                      <p className="truncate font-semibold">{d.name}</p>
                      <p className="text-xs text-ink-500">{d.meta}</p>
                    </div>
                  </li>
                ))}
              </ul>
              {h.designSets.length === 0 && h.designs.length === 0 && <p className="mt-2 text-sm text-ink-500">{t('projects.noDesigns')}</p>}
            </Card>
          ))}
          <p className="text-xs text-ink-500">{t('projects.public.readOnly')}</p>
        </>
      )}
    </main>
  );
}
