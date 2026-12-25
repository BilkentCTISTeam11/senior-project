import { useQueryClient } from '@tanstack/react-query';
import { useEffect, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { Link } from 'react-router';
import { api, isApiError } from '../api/client';
import { useMe } from '../auth/auth.api';
import { formatPrice } from '../catalog/catalog.api';
import { Alert } from '../components/ui/Alert';
import { Button } from '../components/ui/Button';
import { Card, SectionLabel } from '../components/ui/Card';
import { Checkbox } from '../components/ui/Checkbox';
import { Field, Select, TextArea } from '../components/ui/Field';
import { showToast } from '../components/ui/Toast';
import { toErrorText } from '../lib/errorText';
import { loadHomeDesignFurniture, useHomeDesign } from '../rooms/homeDesigns.api';
import type { HomeDetail } from '../rooms/homes.api';
import { buildPresentationPlans } from './presentationPlans';
import { batchesByDesign, projectRendersKey, useProjectRenders, type RenderBatch } from './projectRenders.api';
import {
  useMarkPresentationSeen,
  usePresentation,
  usePresentations,
  usePublishPresentation,
  type PresentationDetail,
  type PresentationItem,
  type ProjectDetail,
  type PublishedPresentation,
} from './projects.api';
import { BatchHeading } from './RendersCard';

const MAX_RENDERS = 12;
const MAX_RENDER_BYTES = 10 * 1024 * 1024;
const RENDER_TYPES = ['image/jpeg', 'image/png', 'image/webp'];

/** PRO-V1-5: publish a frozen presentation of one design set, and read the client's answers on each version. */
export function PresentationCard({ project }: { project: ProjectDetail }) {
  const { t } = useTranslation();
  const versions = usePresentations(project.id);
  const [open, setOpen] = useState<number | null>(null);
  return (
    <Card className="p-4" data-testid="project-presentation">
      <SectionLabel>{t('projects.presentation.title')}</SectionLabel>
      <p className="mt-1 text-sm text-ink-500">{t('projects.presentation.hint')}</p>
      <PublishForm project={project} onPublished={(v) => setOpen(v)} />
      {versions.isError && <Alert tone="danger" className="mt-3">{toErrorText(t, versions.error)}</Alert>}
      {versions.data && versions.data.length > 0 && (
        <ul className="mt-4 divide-y divide-ink-200 rounded-xl border border-ink-200 bg-white" data-testid="presentation-versions">
          {versions.data.map((v) => (
            <li key={v.version} className="p-3">
              <div className="flex flex-wrap items-center justify-between gap-2">
                <div className="min-w-0">
                  <p className="truncate font-semibold">
                    {t('projects.presentation.versionTitle', { version: v.version, title: v.title })}
                    {v.unseen && (
                      <span className="ml-2 rounded-full bg-emerald-100 px-2 py-0.5 text-xs font-semibold text-emerald-700">{t('projects.presentation.newAnswers')}</span>
                    )}
                  </p>
                  <p className="text-xs text-ink-500">
                    {t('projects.presentation.counts', { approved: v.counts.approved, changes: v.counts.changesRequested, comments: v.counts.comments })}
                  </p>
                </div>
                <Button size="sm" variant="secondary" onClick={() => setOpen(open === v.version ? null : v.version)} aria-expanded={open === v.version}>
                  {open === v.version ? t('projects.presentation.close') : t('projects.presentation.open')}
                </Button>
              </div>
              {open === v.version && <VersionView projectId={project.id} version={v.version} unseen={v.unseen} />}
            </li>
          ))}
        </ul>
      )}
    </Card>
  );
}

function PublishForm({ project, onPublished }: { project: ProjectDetail; onPublished: (version: number) => void }) {
  const { t } = useTranslation();
  const me = useMe();
  const qc = useQueryClient();
  const publish = usePublishPresentation(project.id);
  const stored = useProjectRenders(project);
  const sets = project.homes.flatMap((h) => h.designSets.map((s) => ({ ...s, homeId: h.id, homeName: h.name })));
  const [setId, setSetId] = useState(sets[0]?.id ?? '');
  const [title, setTitle] = useState('');
  const [note, setNote] = useState('');
  const [renders, setRenders] = useState<File[]>([]);
  const [chosenIds, setChosenIds] = useState<ReadonlySet<string>>(new Set());
  const [withPlan, setWithPlan] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [skipped, setSkipped] = useState<string[]>([]);
  const [missing, setMissing] = useState<Pick<PublishedPresentation, 'photosLeftOut' | 'photosOtherProject'>>({});
  const chosen = sets.find((s) => s.id === setId) ?? sets[0];
  // Which designs the set holds is asked only when there is something to sort by it.
  const set = useHomeDesign(chosen?.id, Boolean(stored.data?.length));
  const batches = batchesByDesign(stored.data ?? [], new Set(set.data?.members.map((m) => m.designId)));
  // From the list, not from the clicks: in the shown order, and without a picture that was deleted meanwhile.
  const renderIds = batches.flatMap((b) => b.renders).filter((r) => chosenIds.has(r.id)).map((r) => r.id);

  if (sets.length === 0) return <p className="mt-3 text-sm text-ink-500">{t('projects.presentation.noSets')}</p>;

  const pick = (files: FileList | null) => {
    setError(null);
    const list = [...(files ?? [])];
    const bad = list.find((f) => !RENDER_TYPES.includes(f.type) || f.size > MAX_RENDER_BYTES);
    if (bad) return setError(t('projects.presentation.badRender', { name: bad.name }));
    if (list.length + renderIds.length > MAX_RENDERS) return setError(t('projects.presentation.tooManyRenders', { count: MAX_RENDERS }));
    setRenders(list);
  };

  /** The server names a refused render by its place in the request; the designer knows it by its file name. */
  const refusedRender = (e: unknown): string | null => {
    if (!isApiError(e) || (e.code !== 'INVALID_IMAGE' && e.code !== 'PHOTO_TOO_COMPLEX')) return null;
    const index = (e.details as { index?: unknown } | undefined)?.index;
    const file = typeof index === 'number' ? renders[index] : undefined;
    return file ? t(`projects.presentation.refusedRender.${e.code}`, { name: file.name }) : null;
  };

  const toggle = (id: string) => {
    setError(null);
    setChosenIds((ids) => {
      const next = new Set(ids);
      if (!next.delete(id)) next.add(id);
      return next;
    });
  };

  const chosenRenderGone = (e: unknown): string | null => {
    if (!isApiError(e) || e.statusCode !== 404 || (e.details as { field?: unknown } | undefined)?.field !== 'renderIds') return null;
    void qc.invalidateQueries({ queryKey: projectRendersKey(project.id) });
    return t('projects.presentation.chosenRenderGone');
  };

  const submit = async () => {
    if (!chosen || !title.trim()) return setError(t('projects.presentation.titleRequired'));
    setError(null);
    setSkipped([]);
    setMissing({});
    setBusy(true);
    try {
      let plans: { level: string; svg: string }[] = [];
      if (withPlan) {
        const [home, furniture] = await Promise.all([api<HomeDetail>(`/homes/${chosen.homeId}`), loadHomeDesignFurniture(chosen.id, t)]);
        const built = buildPresentationPlans(home, furniture, {
          project: project.name,
          client: project.client?.name ?? '',
          drawnBy: me.data?.name ?? '',
          date: new Date(),
        });
        plans = built.plans;
        setSkipped(built.skipped);
      }
      const done = await publish.mutateAsync({ homeDesignId: chosen.id, title: title.trim(), note: note.trim() || undefined, renderIds, renders, plans });
      showToast(t('projects.presentation.published', { version: done.version }));
      setMissing({ photosLeftOut: done.photosLeftOut, photosOtherProject: done.photosOtherProject });
      setTitle('');
      setNote('');
      setRenders([]);
      setChosenIds(new Set());
      onPublished(done.version);
    } catch (e) {
      setError(refusedRender(e) ?? chosenRenderGone(e) ?? toErrorText(t, e, 'projects.presentation'));
    } finally {
      setBusy(false);
    }
  };

  return (
    <div className="mt-3 space-y-3">
      <Select label={t('projects.presentation.set')} value={chosen?.id ?? ''} onChange={(e) => setSetId(e.target.value)}>
        {sets.map((s) => (
          <option key={s.id} value={s.id}>{`${s.homeName} · ${s.name}`}</option>
        ))}
      </Select>
      <Field label={t('projects.presentation.titleLabel')} value={title} maxLength={120} onChange={(e) => setTitle(e.target.value)} />
      <TextArea label={t('projects.presentation.note')} value={note} maxLength={2000} onChange={(e) => setNote(e.target.value)} />
      {batches.length > 0 && <StoredRenders batches={batches} chosen={chosenIds} total={renderIds.length + renders.length} onToggle={toggle} />}
      <label className="block text-sm">
        <span className="mb-1 block font-medium">{t('projects.presentation.renders')}</span>
        <input type="file" multiple accept={RENDER_TYPES.join(',')} onChange={(e) => pick(e.target.files)} data-testid="presentation-renders" />
        <span className="mt-1 block text-xs text-ink-500">{t('projects.presentation.rendersHint', { count: renders.length })}</span>
      </label>
      <Checkbox checked={withPlan} onChange={(e) => setWithPlan(e.target.checked)}>{t('projects.presentation.withPlan')}</Checkbox>
      {skipped.length > 0 && <Alert tone="warning">{t('projects.presentation.planSkipped', { levels: skipped.join(', ') })}</Alert>}
      {missing.photosLeftOut ? <Alert tone="warning">{t('projects.presentation.photosLeftOut', { count: missing.photosLeftOut })}</Alert> : null}
      {missing.photosOtherProject ? <Alert tone="warning">{t('projects.presentation.photosOtherProject', { count: missing.photosOtherProject })}</Alert> : null}
      {error && <Alert tone="danger">{error}</Alert>}
      <Button onClick={() => void submit()} loading={busy} disabled={busy}>{t('projects.presentation.publish')}</Button>
    </div>
  );
}

/** PRO-V1-7b: the project's stored renders, by design. The limit holds for them and the files together. */
function StoredRenders({ batches, chosen, total, onToggle }: { batches: RenderBatch[]; chosen: ReadonlySet<string>; total: number; onToggle: (id: string) => void }) {
  const { t } = useTranslation();
  return (
    <fieldset className="text-sm" data-testid="presentation-project-renders">
      <legend className="mb-1 font-medium">{t('projects.presentation.projectRenders')}</legend>
      <div className="max-h-96 space-y-3 overflow-y-auto rounded-xl border border-ink-200 bg-white p-3">
        {batches.map((batch) => (
          <div key={batch.key}>
            <BatchHeading batch={batch} />
            <ul aria-label={batch.designName} className="mt-2 grid grid-cols-2 gap-3 sm:grid-cols-3">
              {batch.renders.map((r) => (
                <li key={r.id} className="min-w-0">
                  <label className="block">
                    <img src={r.thumbUrl} alt="" loading="lazy" className="aspect-[4/3] w-full rounded-lg border border-ink-200 bg-ink-100 object-contain" />
                    <span className="mt-1 flex items-start gap-2 py-1">
                      <input
                        type="checkbox"
                        value={r.id}
                        checked={chosen.has(r.id)}
                        disabled={!chosen.has(r.id) && total >= MAX_RENDERS}
                        onChange={() => onToggle(r.id)}
                        className="mt-0.5 size-4 shrink-0 rounded border-ink-300 accent-emerald-500"
                      />
                      <span className="min-w-0 break-words">{r.name}</span>
                    </span>
                  </label>
                </li>
              ))}
            </ul>
          </div>
        ))}
      </div>
      <p className="mt-1 text-xs text-ink-500" role="status">{t('projects.presentation.renderTotal', { chosen: total, max: MAX_RENDERS })}</p>
    </fieldset>
  );
}

function VersionView({ projectId, version, unseen }: { projectId: string; version: number; unseen: boolean }) {
  const { t } = useTranslation();
  const detail = usePresentation(projectId, version);
  const seen = useMarkPresentationSeen(projectId);
  const { mutate } = seen;
  const marked = useRef(false);
  const loaded = Boolean(detail.data);
  useEffect(() => {
    // Once per opening: the refetches the mark itself causes must not mark again.
    if (unseen && loaded && !marked.current) {
      marked.current = true;
      mutate(version);
    }
  }, [unseen, loaded, version, mutate]);
  if (detail.isPending) return <p className="mt-3 text-sm text-ink-500">{t('common.loading')}</p>;
  if (detail.isError) return <Alert tone="danger" className="mt-3">{toErrorText(t, detail.error)}</Alert>;
  return (
    <>
      <PresentationBody presentation={detail.data} />
      {/* As on the client's page: the pictures may show credited catalogue models and photos (CC BY). */}
      <Link className="mt-3 block w-fit py-1 text-xs text-ink-500 underline" to="/credits">
        {t('credits.title')}
      </Link>
    </>
  );
}

/** The parts both the designer and the client see: renders, plan sheets, and the item list per room. */
export function PresentationBody({
  presentation,
  renderItemActions,
}: {
  presentation: Pick<PresentationDetail, 'note' | 'currency' | 'total' | 'unpricedCount' | 'renders' | 'plans' | 'rooms'>;
  renderItemActions?: (item: PresentationItem) => ReactNode;
}) {
  const { t, i18n } = useTranslation();
  const money = (v: number) => formatPrice(v, presentation.currency);
  return (
    <div className="mt-3 space-y-4">
      {presentation.note && <p className="whitespace-pre-line text-sm">{presentation.note}</p>}
      {presentation.renders.length > 0 && (
        <div className="grid gap-3 sm:grid-cols-2">
          {presentation.renders.map((r, i) => (
            <img key={i} src={r.url} width={r.width} height={r.height} alt={t('projects.presentation.renderAlt', { n: i + 1 })} className="h-auto w-full rounded-xl border border-ink-200" loading="lazy" />
          ))}
        </div>
      )}
      {presentation.plans.map((p, i) => (
        <figure key={i} className="overflow-hidden rounded-xl border border-ink-200 bg-white">
          {/* D5: an SVG plan only ever through <img>, where scripts never run. */}
          <img src={p.url} alt={t('projects.presentation.planAlt', { level: p.level })} className="h-auto w-full" loading="lazy" />
          <figcaption className="flex items-center justify-between p-2 text-xs text-ink-500">
            <span>{t('projects.presentation.planCaption', { level: p.level })}</span>
            <a href={p.url} target="_blank" rel="noreferrer" className="font-semibold text-emerald-700">{t('projects.presentation.openPlan')}</a>
          </figcaption>
        </figure>
      ))}
      {presentation.rooms.map((room, i) => (
        <section key={i} className="space-y-2">
          <div className="flex items-baseline justify-between">
            <h3 className="font-semibold">{room.name}</h3>
            <span className="text-sm text-ink-500">{money(room.total)}</span>
          </div>
          <ul className="space-y-2">
            {room.items.map((item) => (
              <li key={item.key} className="rounded-xl border border-ink-200 bg-white p-3" data-testid="presentation-item">
                <div className="flex gap-3">
                  {item.imageUrl ? (
                    <img src={item.imageUrl} alt="" className="h-16 w-16 shrink-0 rounded-lg object-cover" loading="lazy" />
                  ) : (
                    <div className="h-16 w-16 shrink-0 rounded-lg bg-ink-100" aria-hidden />
                  )}
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">
                      {item.name || t('editor.external.nameless')}
                      {item.variantName && <span className="font-normal text-ink-500"> · {item.variantName}</span>}
                    </p>
                    <p className="text-xs text-ink-500">
                      {t(item.priceMissing ? 'projects.presentation.itemMetaNoPrice' : 'projects.presentation.itemMeta', {
                        vendor: item.external ? t('editor.external.nameless') : item.vendorName,
                        quantity: item.quantity.toLocaleString(i18n.language, { maximumFractionDigits: 2 }),
                        unit: t(`projects.presentation.unit.${item.unit}`),
                        price: money(item.unitPrice),
                      })}
                    </p>
                    <p className="text-sm font-semibold">{item.priceMissing ? t('projects.presentation.priceMissing') : money(item.total)}</p>
                    {item.status && (
                      <p className={item.status === 'APPROVED' ? 'text-xs font-semibold text-emerald-700' : 'text-xs font-semibold text-amber-700'}>
                        {t(`projects.presentation.status.${item.status}`)}
                      </p>
                    )}
                  </div>
                </div>
                {item.comments.length > 0 && (
                  <ul className="mt-2 space-y-1 border-t border-ink-100 pt-2 text-sm">
                    {item.comments.map((c, j) => (
                      <li key={j}>
                        <span className="font-semibold">{c.authorName ?? t('projects.presentation.client')}</span>
                        <span className="text-ink-500"> · {new Date(c.createdAt).toLocaleDateString(i18n.language)}</span>
                        {c.kind === 'CHANGES_REQUESTED' && <span className="text-amber-700"> · {t('projects.presentation.status.CHANGES_REQUESTED')}</span>}
                        <p className="whitespace-pre-line">{c.body}</p>
                      </li>
                    ))}
                  </ul>
                )}
                {renderItemActions?.(item)}
              </li>
            ))}
          </ul>
          {room.quoteOnly.length > 0 && (
            <p className="text-xs text-ink-500">{t('projects.presentation.quoteOnly', { items: room.quoteOnly.join(', ') })}</p>
          )}
        </section>
      ))}
      <p className="text-right font-semibold">{t('projects.presentation.total', { total: money(presentation.total) })}</p>
      {presentation.unpricedCount ? <p className="text-right text-xs text-ink-500">{t('projects.presentation.unpriced', { count: presentation.unpricedCount })}</p> : null}
    </div>
  );
}
