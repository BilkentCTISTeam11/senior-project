import { lazy, Suspense, useEffect, useMemo, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/Button';
import { cn } from '../../lib/cn';
import { useAdminMe } from '../access.api';
import { type ModularBounds, type ModularPresetLayout, type ModularSystemDetail, type ModularValidateResult, useValidateModularSystem } from '../modular.api';
import { asFormDraft, reasonText } from '../modular.logic';
import { adminButton, adminControl } from '../styles';
import { ModularError } from './ModularError';
import type { PreviewMember } from './ModularPresetCanvas';

const ModularPresetCanvas = lazy(() => import('./ModularPresetCanvas'));
const cm = (m: number) => Math.round(m * 100);
const signed = (n: number) => (n > 0 ? `+${n}` : String(n));

/** MOD-2 §5 Doğrula: payload issues, one tile per preset (thumbnail until opened, one canvas at a time) and the coverage rows. */
export function PreviewTab({ system }: { system: ModularSystemDetail }) {
  const { t } = useTranslation();
  // `validate` is refused for ANALYST: wait until the role is known before deciding to call it (a deep link opens cold).
  const me = useAdminMe();
  const known = !me.isPending;
  const readOnly = me.data?.readOnly ?? false;
  const validate = useValidateModularSystem(system.id);
  const payload = useMemo(() => asFormDraft(system.currentRevision?.payload), [system.currentRevision]);
  const [finishKey, setFinishKey] = useState<string | null>(null);
  const [openKey, setOpenKey] = useState<string | null>(null);
  const [top, setTop] = useState(false);
  const { mutate } = validate;
  useEffect(() => {
    if (known && !readOnly) mutate();
  }, [known, readOnly, mutate, system.contentVersion]);

  if (!known) {
    return (
      <p className="text-ink-500" role="status">
        {t('common.loading')}
      </p>
    );
  }
  if (readOnly) {
    return (
      <p role="status" className="rounded-xl border border-ink-200 bg-white px-4 py-3 text-[13px] text-ink-700">
        {t('admin.modular.preview.readOnly')}
      </p>
    );
  }
  const finish = finishKey ?? payload?.finishes[0]?.key ?? '';
  const data = validate.data;
  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end gap-3">
        <label className="space-y-1">
          <span className="block text-[11px] font-semibold text-ink-500">{t('admin.modular.preview.finish')}</span>
          <select className={cn(adminControl, 'h-10 w-[200px]')} value={finish} onChange={(e) => setFinishKey(e.target.value)} aria-label={t('admin.modular.preview.finish')}>
            {(payload?.finishes ?? []).map((f) => (
              <option key={f.key} value={f.key}>
                {f.labelTr}
              </option>
            ))}
          </select>
        </label>
        <button type="button" aria-pressed={top} className={cn('h-11 rounded-[10px] px-4 text-sm font-semibold', top ? 'bg-ink-950 text-white' : 'border border-ink-200 bg-white text-ink-950')} onClick={() => setTop(!top)}>
          {t('admin.modular.preview.top')}
        </button>
        <Button variant="secondary" className={adminButton.secondary} loading={validate.isPending} onClick={() => validate.mutate()}>
          {t('admin.modular.preview.rerun')}
        </Button>
      </div>
      {validate.isError && <ModularError error={validate.error} />}
      {validate.isPending && !data && (
        <p className="text-ink-500" role="status">
          {t('common.loading')}
        </p>
      )}
      {data && (
        <>
          {data.issues.length > 0 ? (
            <ul role="alert" className="list-disc space-y-1 pl-5 text-sm text-danger-600" aria-label={t('admin.modular.preview.issues')}>
              {data.issues.map((r) => (
                <li key={r}>{reasonText(t, r)}</li>
              ))}
            </ul>
          ) : (
            <p role="status" className="text-sm text-[#1a8552]">
              {t('admin.modular.preview.noIssues')}
            </p>
          )}
          {data.presets.length === 0 && <p className="text-ink-500">{t('admin.modular.preview.noPresets')}</p>}
          <div className="grid gap-4 lg:grid-cols-2">
            {data.presets.map((preset) => (
              <PresetTile
                key={preset.key}
                preset={preset}
                label={payload?.presets.find((p) => p.key === preset.key)?.labelTr ?? preset.key}
                finish={finish}
                data={data}
                system={system}
                open={openKey === preset.key}
                top={top}
                onToggle={() => setOpenKey(openKey === preset.key ? null : preset.key)}
              />
            ))}
          </div>
        </>
      )}
    </div>
  );
}

function PresetTile({
  preset,
  label,
  finish,
  data,
  system,
  open,
  top,
  onToggle,
}: {
  preset: ModularPresetLayout;
  label: string;
  finish: string;
  data: ModularValidateResult;
  system: ModularSystemDetail;
  open: boolean;
  top: boolean;
  onToggle: () => void;
}) {
  const { t } = useTranslation();
  const payload = asFormDraft(system.currentRevision?.payload);
  const members: PreviewMember[] = useMemo(
    () =>
      preset.modules.map((m) => {
        const row = system.mapping.find((r) => r.moduleKey === m.moduleKey && r.finishKey === finish);
        const fp = payload?.modules.find((x) => x.key === m.moduleKey)?.footprint;
        const box = preset.bounds?.members.find((b) => b.itemId === m.itemId);
        return {
          itemId: m.itemId,
          moduleKey: m.moduleKey,
          x: m.x,
          z: m.z,
          rotationY: m.rotationY,
          width: box?.width ?? fp?.w ?? 1,
          depth: box?.depth ?? fp?.d ?? 1,
          glbUrl: row ? (row.product.mobileGlbUrl ?? row.product.glbUrl) : null,
        };
      }),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [preset, finish, system.mapping, system.currentRevision],
  );
  const rect = preset.bounds?.rect ?? null;
  return (
    <section data-preset={preset.key} aria-label={label} className="space-y-3 rounded-[14px] border border-ink-200 bg-white p-4">
      <div className="flex flex-wrap items-center gap-3">
        <h3 className="text-[15px] font-semibold text-ink-950">{label}</h3>
        <span className={cn('rounded-full px-2.5 py-1 text-[11px] font-semibold', preset.ok ? 'bg-emerald-100 text-[#1a8552]' : 'bg-[#fde6e3] text-danger-600')}>{preset.ok ? t('admin.modular.preview.ok') : t('admin.modular.preview.broken')}</span>
        {rect && (
          <span data-testid={`size-${preset.key}`} className="text-xs text-ink-500">
            {cm(rect.maxX - rect.minX)} × {cm(rect.maxZ - rect.minZ)} cm
          </span>
        )}
      </div>
      <div className="relative aspect-[4/3] overflow-hidden rounded-xl bg-ink-100">
        {open ? (
          <Suspense fallback={<p className="p-4 text-sm text-ink-500">{t('common.loading')}</p>}>
            <ModularPresetCanvas members={members} rect={rect} top={top} />
          </Suspense>
        ) : (
          <>
            <Thumb members={members} bounds={preset.bounds} />
            <button type="button" onClick={onToggle} className="absolute inset-x-3 bottom-3 h-11 rounded-[10px] bg-white/95 text-[13px] font-semibold text-ink-950 shadow">
              {t('admin.modular.preview.open3d')}
            </button>
          </>
        )}
      </div>
      {open && (
        <button type="button" className="inline-flex h-11 items-center text-xs font-semibold text-copper-600 hover:underline" onClick={onToggle}>
          {t('admin.modular.preview.close3d')}
        </button>
      )}
      {preset.reasons.length > 0 && (
        <ul role="alert" className="list-disc space-y-1 pl-5 text-sm text-danger-600" aria-label={t('admin.modular.preview.issues')}>
          {preset.reasons.map((r) => (
            <li key={r}>{reasonText(t, r)}</li>
          ))}
        </ul>
      )}
      <ul className="divide-y divide-ink-200 text-[13px]">
        {preset.modules.map((m) => {
          const cell = data.coverage.find((c) => c.moduleKey === m.moduleKey && c.finishKey === finish);
          const delta = cell?.footprintDeltaCm;
          return (
            <li key={m.itemId} data-coverage={`${m.moduleKey}|${finish}`} className="flex flex-wrap items-center gap-x-3 gap-y-1 py-1.5">
              <span className="font-mono text-xs text-ink-700">{m.moduleKey}</span>
              {cell?.state === 'mapped' ? (
                <>
                  <span className="text-ink-950">{cell.productName}</span>
                  {delta && <span className={cn('text-xs font-semibold', Math.abs(delta.dw) <= 1 && Math.abs(delta.dd) <= 1 ? 'text-[#1a8552]' : 'text-danger-600')}>Δ {signed(delta.dw)} / {signed(delta.dd)} cm</span>}
                  {(cell.problems ?? []).map((p) => (
                    <span key={p} className="text-xs text-danger-600">
                      {reasonText(t, p)}
                    </span>
                  ))}
                </>
              ) : (
                <span className="text-ink-500">{t('admin.modular.preview.missing')}</span>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** A flat top-view sketch of a preset (cheap, no WebGL): the tile stays a thumbnail until it is opened. */
function Thumb({ members, bounds }: { members: PreviewMember[]; bounds: ModularBounds | null }) {
  if (!bounds) return null;
  const { rect } = bounds;
  const pad = 0.15;
  const w = rect.maxX - rect.minX + pad * 2;
  const d = rect.maxZ - rect.minZ + pad * 2;
  return (
    <svg viewBox={`${rect.minX - pad} ${rect.minZ - pad} ${w} ${d}`} className="size-full" aria-hidden>
      {members.map((m) => (
        <rect
          key={m.itemId}
          x={-m.width / 2}
          y={-m.depth / 2}
          width={m.width}
          height={m.depth}
          transform={`translate(${m.x} ${m.z}) rotate(${(-m.rotationY * 180) / Math.PI})`}
          fill={m.glbUrl ? '#e7b48f' : '#9ca3af'}
          stroke="#44403c"
          strokeWidth={0.01}
        />
      ))}
    </svg>
  );
}
