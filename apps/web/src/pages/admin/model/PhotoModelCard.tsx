import { lazy, Suspense, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { AdminCard } from '../../../admin/components/AdminCard';
import { formatDateTime } from '../../../admin/format';
import { isApiError } from '../../../api/client';
import { BeforeAfterViewer } from '../../../components/capture/BeforeAfterViewer';
import { useHeldBlob } from '../../../lib/heldBlob';
import { CORRECTION_COUNT_KEYS, type PhotoModelAnswerValue, type PhotoModelView, PHOTO_MODEL_VIEWS } from '../../../vendor/photoModel.api';
import { checkRowSentence, usePhotoModelText } from '../../vendor/photoModel/photoModelText';
import { type AdminAcceptedFail, type AdminPhotoModel, type AdminPhotoModelCheck, adminPhotoModelOf } from './photoModelAdmin';

const ModelCanvas = lazy(() => import('../../../components/catalog/ModelCanvas'));

/** The id of the card's fixed sentence (nothing here decides). */
export const PHOTO_MODEL_DISCLAIMER_ID = 'photo-model-disclaimer';

const P = 'admin.models.photoModel';

/**
 * OC-10a part 10, admin: where a TIER3_PHOTO_MODEL version came from. It opens with the fixed sentence that the model was
 * built by our program from the satıcı's photos following a description the AI wrote, and that nothing here decides
 * (OC-00 rule 11): no control of this card approves or rejects, nothing is copied into the decision, and no number that
 * reads as a score is shown (rule 21). What it holds, read-only:
 *   - the accepted version's six renders (the shared viewer, private files fetched as blobs, only when the role may open
 *     them: `canViewFiles`; a read-only role requests nothing) and a 3D preview from its GLB on request;
 *   - the check table with its detail, the flags, and the satıcı's acceptance: each FAIL with how it was cleared (answered,
 *     confirmed "the product is like this", or for a fault of ours accepted as it is), by whom and when, and the unchecked
 *     layers the satıcı ticked; when the version was accepted again since, that this asset can be neither approved nor retried;
 *   - every version with its parent, and every round with the satıcı's sentences, marks, counts and answers as plain text;
 *   - when the run's renders are deleted (with the purge's grace), or that they were;
 *   - that there is no AI note for models built from photos in this version.
 */
export function PhotoModelCard({ assetId, value }: { assetId: string; value: unknown }) {
  const { t, i18n } = useTranslation();
  const model = adminPhotoModelOf(value, assetId);
  const when = (iso: string | null) => (iso ? formatDateTime(iso, i18n.language) : '—');
  return (
    <AdminCard title={t(`${P}.title`)}>
      <div className="space-y-5 text-[13px] text-ink-700" data-testid="photo-model-card">
        <p id={PHOTO_MODEL_DISCLAIMER_ID} className="rounded-[10px] bg-ink-100 p-3 text-[13px] font-semibold text-ink-900">
          {t(`${P}.disclaimer`)}
        </p>
        {!model ? (
          <p role="alert">{t(`${P}.unreadable`)}</p>
        ) : (
          <>
            {/* Review of f25b24c6 (M4): said, not enforced here; the decision bar stays as it is and the API answers 409. */}
            {!model.accepted.linked && (
              <p data-testid="photo-model-not-linked" className="rounded-[10px] border border-ink-950 p-3 text-[13px] font-semibold text-ink-950">
                {t(`${P}.notLinked`)}
              </p>
            )}
            <RunFacts model={model} when={when} />
            <p data-testid="photo-model-ai-note">{t(`${P}.aiNote`)}</p>
            <Files assetId={assetId} model={model} />
            <Checks model={model} />
            <Acceptance model={model} when={when} />
            <Versions model={model} when={when} />
            <Rounds model={model} when={when} />
          </>
        )}
      </div>
    </AdminCard>
  );
}

function RunFacts({ model, when }: { model: AdminPhotoModel; when: (iso: string | null) => string }) {
  const { t } = useTranslation();
  const { run, accepted } = model;
  const minutes = run.purgeGraceSeconds !== null ? Math.ceil(run.purgeGraceSeconds / 60) : null;
  return (
    <dl className="grid gap-x-4 gap-y-1 sm:grid-cols-2" data-testid="photo-model-run-facts">
      <div>{t(`${P}.acceptedVersion`, { n: accepted.n })}</div>
      <div>{t(`${P}.runStatus`, { status: t(`${P}.status.${run.status}`, { defaultValue: run.status ?? '—' }) })}</div>
      <div>{t(`${P}.runStarted`, { date: when(run.createdAt) })}</div>
      {run.roundsUsed !== null && <div>{t(`${P}.roundsUsed`, { count: run.roundsUsed })}</div>}
      <div className="sm:col-span-2 font-semibold text-ink-950" data-testid="photo-model-files-date">
        {run.filesPurged
          ? t(`${P}.filesPurged`)
          : run.filesDeleteAt
            ? t(`${P}.filesDelete`, { date: when(run.filesDeleteAt), minutes: minutes ?? 0 })
            : t(`${P}.filesDateUnknown`)}
      </div>
    </dl>
  );
}

function Files({ assetId, model }: { assetId: string; model: AdminPhotoModel }) {
  const { t } = useTranslation();
  const [view, setView] = useState<PhotoModelView>('front');
  const { accepted, run, canViewFiles } = model;
  const views = PHOTO_MODEL_VIEWS.map((entry) => ({ view: entry, label: t(`${P}.view.${entry}`, { defaultValue: entry }) }));
  let body;
  if (run.filesPurged) body = <p>{t(`${P}.rendersGone`)}</p>;
  else if (!canViewFiles) body = <p className="font-semibold text-ink-950" data-testid="photo-model-role-cannot">{t(`${P}.roleCannot`)}</p>;
  else if (accepted.renders.length === 0) body = <p>{t(`${P}.noRenders`)}</p>;
  else {
    body = (
      <div className="space-y-4">
        <BeforeAfterViewer<PhotoModelView>
          identity={`${assetId}:photo-model`}
          panes={[{ id: 'accepted', label: t(`${P}.rendersPane`, { n: accepted.n }), images: accepted.renders.map((render) => ({ view: render.view, source: { apiPath: render.apiPath } })) }]}
          views={views}
          selectedView={view}
          onSelectView={setView}
          axesNote={false}
          lazy
        />
        <Preview assetId={assetId} apiPath={accepted.glbApiPath} />
      </div>
    );
  }
  return (
    <section aria-label={t(`${P}.rendersTitle`)} className="space-y-2">
      <h3 className="text-sm font-semibold text-ink-950">{t(`${P}.rendersTitle`)}</h3>
      {body}
    </section>
  );
}

/** The accepted version's own GLB (the run's file), fetched only when asked for, held as a blob and revoked on leaving. */
function Preview({ assetId, apiPath }: { assetId: string; apiPath: string | null }) {
  const { t } = useTranslation();
  const [open, setOpen] = useState(false);
  const [broken, setBroken] = useState(false);
  const held = useHeldBlob(`${assetId}:photo-model:glb`, apiPath, { enabled: open });
  if (!apiPath) return <p>{t(`${P}.previewNone`)}</p>;
  const gone = held.state === 'failed' && isApiError(held.error) && held.error.statusCode === 404;
  return (
    <div className="space-y-2" data-testid="photo-model-admin-preview">
      {!open ? (
        <button type="button" onClick={() => setOpen(true)} className="min-h-11 rounded-[9px] border border-ink-200 bg-white px-4 text-sm font-semibold text-ink-950 hover:bg-ink-100">
          {t(`${P}.previewOpen`)}
        </button>
      ) : gone ? (
        <p role="status">{t(`${P}.rendersGone`)}</p>
      ) : held.state === 'failed' || broken ? (
        <div role="alert" className="space-y-2">
          <p>{t(`${P}.previewFailed`)}</p>
          <button type="button" onClick={() => { setBroken(false); held.retry(); }} className="inline-flex min-h-11 min-w-11 items-center font-semibold text-ink-900 underline underline-offset-2">
            {t('common.retry')}
          </button>
        </div>
      ) : held.state === 'ready' && held.url ? (
        <div className="flex h-[300px] items-center justify-center overflow-hidden rounded-[10px] bg-ink-100">
          <Suspense fallback={<p role="status">{t('common.loading')}</p>}>
            <ModelCanvas key={held.url} url={held.url} onError={() => setBroken(true)} />
          </Suspense>
        </div>
      ) : (
        <p role="status">{t('common.loading')}</p>
      )}
    </div>
  );
}

/**
 * One check row: its code, then (OC-00 rule 23 (b)) the sentence the vendor saw for it, by the vendor page's own function and
 * keys (`checkRowSentence`, `vendorPhotoModel.version.checks.*`) in the admin's current language. A row the vendor read no
 * sentence for (a pass, a code without one) shows the code alone. No score, band or cost (rule 21).
 */
function CheckRow({ row }: { row: AdminPhotoModelCheck }) {
  const { t } = useTranslation();
  const vendorText = usePhotoModelText();
  const vendorSentence = checkRowSentence(vendorText, row);
  const facts = [
    t(`${P}.level.${row.level}`, { defaultValue: row.level }),
    t(`${P}.layer`, { layer: t(`${P}.layers.${row.layer}`, { defaultValue: row.layer }) }),
    row.independent ? t(`${P}.independent`, { value: t(`${P}.independentValue.${row.independent}`, { defaultValue: row.independent }) }) : null,
    row.calibrated !== null ? t(row.calibrated ? `${P}.calibrated` : `${P}.notCalibrated`) : null,
  ].filter(Boolean);
  return (
    <li data-check-row={row.code} data-check-level={row.level} className="space-y-1 rounded-[9px] border border-ink-200 p-3">
      <p className="font-mono text-[12px] font-semibold text-ink-950 [overflow-wrap:anywhere]">{row.code}</p>
      {vendorSentence && <p data-check-vendor-sentence className="text-ink-900">{vendorSentence}</p>}
      <p>{facts.join(' · ')}</p>
      {row.detail.length > 0 && (
        <dl className="grid grid-cols-[auto_1fr] gap-x-3 gap-y-0.5 text-[12px]" data-check-detail>
          {row.detail.map((entry) => (
            <div key={entry.key} className="contents">
              <dt className="font-mono text-ink-500">{entry.key}</dt>
              <dd className="min-w-0 font-mono text-ink-900 [overflow-wrap:anywhere]">{entry.value}</dd>
            </div>
          ))}
        </dl>
      )}
    </li>
  );
}

function Checks({ model }: { model: AdminPhotoModel }) {
  const { t } = useTranslation();
  // The finding rows counted from the table itself (the API's `flags` is the same list; the table is what is shown).
  const { checks } = model.accepted;
  const flags = checks.filter((row) => row.level === 'FAIL' || row.level === 'FLAG');
  return (
    <section aria-label={t(`${P}.checksTitle`)} className="space-y-2" data-testid="photo-model-checks-admin">
      <h3 className="text-sm font-semibold text-ink-950">{t(`${P}.checksTitle`)}</h3>
      <p>{flags.length > 0 ? t(`${P}.flagsCount`, { count: flags.length }) : t(`${P}.noFlags`)}</p>
      {checks.length === 0 ? <p>{t(`${P}.noChecks`)}</p> : <ul className="space-y-2">{checks.map((row, index) => <CheckRow key={`${row.code}:${index}`} row={row} />)}</ul>}
    </section>
  );
}

/** An answer as plain text: yes or no in words, a number, or the words given. */
function answerText(t: (key: string) => string, answer: PhotoModelAnswerValue | null): string {
  if (!answer) return '—';
  if ('yes' in answer) return t(answer.yes ? `${P}.yes` : `${P}.no`);
  if ('count' in answer) return String(answer.count);
  if ('choice' in answer) return answer.choice;
  return answer.text;
}

/**
 * Review of f25b24c6 (M2): what the satıcı said for a CONFIRMED row, as the satıcı saw it. The stored statement is used as
 * it is: ACCEPTED_AS_IS (a fault of ours, ticked "I accept it as it is") or PRODUCT_IS_LIKE_THIS. Only when none is stored
 * (null) is it derived from the check table, as the API decides it (every FAIL row of the code is ours: TEAM). A value
 * outside the list reads neutrally.
 */
function confirmedKey(fail: AdminAcceptedFail, checks: readonly AdminPhotoModelCheck[]): 'byConfirmed' | 'byAcceptedAsIs' | 'byConfirmedOther' {
  if (fail.statement === 'ACCEPTED_AS_IS') return 'byAcceptedAsIs';
  if (fail.statement === 'PRODUCT_IS_LIKE_THIS') return 'byConfirmed';
  if (fail.statement === 'OTHER') return 'byConfirmedOther';
  const rows = checks.filter((row) => row.code === fail.code && row.level === 'FAIL');
  return rows.length > 0 && rows.every((row) => row.team) ? 'byAcceptedAsIs' : 'byConfirmed';
}

function Acceptance({ model, when }: { model: AdminPhotoModel; when: (iso: string | null) => string }) {
  const { t } = useTranslation();
  const { acceptance, acceptedById, acceptedAt, uncheckedLayers } = model.accepted;
  const by = acceptance?.acceptedById ?? acceptedById;
  return (
    <section aria-label={t(`${P}.acceptanceTitle`)} className="space-y-2" data-testid="photo-model-acceptance">
      <h3 className="text-sm font-semibold text-ink-950">{t(`${P}.acceptanceTitle`)}</h3>
      <p>{t(`${P}.acceptedBy`, { user: by ?? '—', date: when(acceptance?.at ?? acceptedAt) })}</p>
      {!acceptance ? (
        <p>{t(`${P}.acceptanceMissing`)}</p>
      ) : (
        <>
          {acceptance.fails.length === 0 ? (
            <p>{t(`${P}.noAcceptedFails`)}</p>
          ) : (
            <ul className="space-y-1.5" data-testid="photo-model-accepted-fails">
              {acceptance.fails.map((fail) => {
                const question = fail.questionId ? model.questions.find((entry) => entry.id === fail.questionId) : null;
                return (
                  <li key={fail.code} data-accepted-fail={fail.code} data-by={fail.by ?? undefined} className="rounded-[9px] border border-ink-200 p-3">
                    <span className="font-mono text-[12px] font-semibold text-ink-950">{fail.code}</span>{' '}
                    {fail.by === 'CONFIRMED'
                      ? t(`${P}.${confirmedKey(fail, model.accepted.checks)}`)
                      : fail.by === 'ANSWERED'
                        ? t(`${P}.byAnswered`, { answer: answerText(t, question?.answer ?? null) })
                        : t(`${P}.byUnknown`)}
                  </li>
                );
              })}
            </ul>
          )}
          <p data-testid="photo-model-compared-layers">
            {uncheckedLayers.length === 0
              ? t(`${P}.noUnchecked`)
              : t(`${P}.comparedLayers`, {
                  ticked: acceptance.comparedLayers.map((layer) => t(`${P}.layers.${layer}`, { defaultValue: layer })).join(', ') || '—',
                })}
          </p>
        </>
      )}
    </section>
  );
}

function Versions({ model, when }: { model: AdminPhotoModel; when: (iso: string | null) => string }) {
  const { t } = useTranslation();
  const byId = new Map(model.versions.map((version) => [version.id, version]));
  return (
    <section aria-label={t(`${P}.versionsTitle`)} className="space-y-2" data-testid="photo-model-versions">
      <h3 className="text-sm font-semibold text-ink-950">{t(`${P}.versionsTitle`)}</h3>
      <ul className="space-y-1">
        {model.versions.map((version) => {
          const parent = version.parentVersionId ? byId.get(version.parentVersionId) : null;
          return (
            <li key={version.id} data-version-n={version.n} className={version.id === model.accepted.id ? 'font-semibold text-ink-950' : undefined}>
              {[
                t(`${P}.versionN`, { n: version.n }),
                t(`${P}.origin.${version.origin}`, { defaultValue: version.origin ?? '—' }),
                version.layer ? t(`${P}.roundLayer.${version.layer}`, { defaultValue: version.layer }) : null,
                t(`${P}.versionStatus.${version.status}`, { defaultValue: version.status ?? '—' }),
                parent ? t(`${P}.fromVersion`, { n: parent.n }) : version.parentVersionId ? t(`${P}.fromGone`) : null,
                when(version.createdAt),
                version.acceptedAt ? t(`${P}.acceptedOn`, { date: when(version.acceptedAt) }) : null,
                // OC-17 part A5 review (3): a forced revision whose unnamed parts changed (admin only).
                version.unnamedDrift ? t(`${P}.unnamedDrift`) : null,
              ].filter(Boolean).join(' · ')}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function Rounds({ model, when }: { model: AdminPhotoModel; when: (iso: string | null) => string }) {
  const { t } = useTranslation();
  const n = new Map(model.versions.map((version) => [version.id, version.n]));
  if (model.rounds.length === 0) {
    return (
      <section aria-label={t(`${P}.roundsTitle`)} className="space-y-2" data-testid="photo-model-rounds">
        <h3 className="text-sm font-semibold text-ink-950">{t(`${P}.roundsTitle`)}</h3>
        <p>{t(`${P}.noRounds`)}</p>
      </section>
    );
  }
  return (
    <section aria-label={t(`${P}.roundsTitle`)} className="space-y-2" data-testid="photo-model-rounds">
      <h3 className="text-sm font-semibold text-ink-950">{t(`${P}.roundsTitle`)}</h3>
      <p className="text-[12px] text-ink-500">{t(`${P}.untrusted`)}</p>
      <ol className="space-y-2">
        {model.rounds.map((round) => (
          <li key={round.id} data-admin-round={round.origin} data-round-state={round.state} className="space-y-1 rounded-[9px] border border-ink-200 p-3">
            <p className="font-semibold text-ink-950">
              {[
                t(`${P}.origin.${round.origin}`, { defaultValue: round.origin }),
                round.layer ? t(`${P}.roundLayer.${round.layer}`, { defaultValue: round.layer }) : null,
                t(`${P}.roundState.${round.state}`, { defaultValue: round.state }),
                round.versionN !== null ? t(`${P}.made`, { n: round.versionN }) : null,
              ].filter(Boolean).join(' · ')}
            </p>
            <p className="text-[12px] text-ink-500">
              {[when(round.createdAt), round.baseVersionId && n.has(round.baseVersionId) ? t(`${P}.onVersion`, { n: n.get(round.baseVersionId) }) : null, round.reason ? t(`${P}.reason`, { reason: round.reason }) : null]
                .filter(Boolean)
                .join(' · ')}
            </p>
            {round.points.length > 0 && (
              <ol className="list-decimal space-y-1 pl-5">
                {round.points.map((point, index) => (
                  <li key={index}>
                    <span className="text-ink-950 [overflow-wrap:anywhere]">{point.text}</span>
                    {point.photo && <span className="block text-[12px] text-ink-500">{t(`${P}.markPhoto`, { n: point.photo.index + 1 })}</span>}
                    {point.render && (
                      <span className="block text-[12px] text-ink-500">
                        {t(`${P}.markRender`, { view: t(`${P}.view.${point.render.view}`, { defaultValue: point.render.view }), n: n.get(point.render.versionId) ?? '—' })}
                      </span>
                    )}
                    {point.counts &&
                      CORRECTION_COUNT_KEYS.flatMap((key) => (point.counts?.[key] !== undefined ? [key] : [])).map((key) => (
                        <span key={key} className="block text-[12px] text-ink-500">
                          {t(`${P}.count`, { name: t(`${P}.counts.${key}`, { defaultValue: key }), value: point.counts![key] })}
                        </span>
                      ))}
                  </li>
                ))}
              </ol>
            )}
            {round.answers.length > 0 && (
              <ul className="list-disc space-y-1 pl-5">
                {round.answers.map((entry) => (
                  <li key={entry.questionId} className="[overflow-wrap:anywhere]">
                    {t(`${P}.answerLine`, { question: entry.text ?? entry.code ?? '—', answer: answerText(t, entry.answer) })}
                  </li>
                ))}
              </ul>
            )}
          </li>
        ))}
      </ol>
    </section>
  );
}
