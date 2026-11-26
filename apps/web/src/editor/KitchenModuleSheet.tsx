/**
 * CV3-05a §6.2 (05a3) — the module sheet (modal, stacked over the kitchen sheet: `kitchenModule`). Width chips (a
 * disabled chip names its reason, from a check of that size) and an "Özel" −/+ 1 cm stepper with a cm field; the
 * "Konum" −/+ 1 / 5 cm stepper along the run (m10, for touch screen-reader users); heights (wall 54/72/90, top-aligned;
 * tall 217/235); the depth when it is not fixed; the declared options (infeasible values disabled; `blindSide` only
 * shown, it follows the corner); the look as summary rows that open the option picker (05a5b); "Türünü değiştir" within the line. Steppers coalesce
 * (m6) and every press is checked; a refused press says why.
 */
import { useEffect, useId, useMemo, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import type { TFunction } from 'i18next';
import { layoutRuns, runKindAccepts, type TemplateCatalogEntry } from '@keyif/scene-engine';
import type { PlacedItemConfig } from '@keyif/scene-schema';
import { ChipRadios, Disclosure, PRESS } from './KitchenControls';
import { KitchenLookRow } from './KitchenLookRow';
import { dimsOf, useEditorStore } from './editor.store';
import { kitchenRefusalText, type ModuleConfigPatch, type RunActionResult } from './kitchen';
import { runScreenSign } from './kitchenCamera';
import { cn } from '../lib/cn';
import { Sheet } from './sheets/Sheet';

const cm = (m: number) => Math.round(m * 100);
const LOOK = ['frontFinish', 'handle', 'carcass'] as const;

/**
 * A −/+ stepper. With `screenSign` (the "Konum" stepper) the buttons are named and ordered by what they do on screen
 * ("5 cm sola", "1 cm sağa": the left ones move the module left, whatever way the run's `t` points); without it they are
 * −/+ (review a11y m3, m6: the label carries no unit, the buttons do).
 */
function Stepper({
  label,
  value,
  valueLabel,
  onStep,
  steps,
  testId,
  screenSign,
}: {
  label: string;
  value: string;
  /** What a screen reader hears for the value (the visible one may be bare). */
  valueLabel?: string;
  onStep: (delta: number) => void;
  steps: number[];
  testId?: string;
  screenSign?: 1 | -1;
}) {
  const { t } = useTranslation();
  const deltas = [...[...steps].reverse().map((d) => -d), ...steps];
  const ordered = screenSign === -1 ? deltas.reverse() : deltas;
  const button = (d: number) => {
    const size = Math.abs(d);
    if (screenSign === undefined)
      return { key: String(d), text: d < 0 ? `−${size}` : `+${size}`, name: t(d < 0 ? 'editor.kitchen.module.minus' : 'editor.kitchen.module.plus', { label, cm: size }) };
    const left = d * screenSign < 0;
    return { key: String(d), text: left ? `◀ ${size}` : `${size} ▶`, name: t(left ? 'editor.kitchen.module.moveLeft' : 'editor.kitchen.module.moveRight', { label, cm: size }) };
  };
  const side = (list: number[]) =>
    list.map((d) => {
      const b = button(d);
      return (
        <button key={b.key} type="button" className={cn('h-11 min-w-11 rounded-full border border-ink-200 px-2 text-[13px] font-medium', PRESS)} aria-label={b.name} onClick={() => onStep(d)}>
          <span aria-hidden>{b.text}</span>
        </button>
      );
    });
  const half = ordered.length / 2;
  return (
    <div className="flex items-center gap-1.5" role="group" aria-label={label} data-testid={testId}>
      {side(ordered.slice(0, half))}
      <span className="min-w-16 text-center text-[13px] font-semibold tabular-nums" aria-live="polite">
        <span aria-hidden={valueLabel ? true : undefined}>{value}</span>
        {valueLabel && <span className="sr-only">{valueLabel}</span>}
      </span>
      {side(ordered.slice(half))}
    </div>
  );
}

/**
 * Everything the module groups read of one module and its run: the item, its template, the run layout and member, the width and option
 * checks (once per settled scene) and which way +t points on screen. Shared by the kitchen's module sheet and the storage editor's
 * "Ölçüler" tab (09m2).
 */
export function useModuleData(id: string) {
  const { t } = useTranslation();
  const scene = useEditorStore((s) => s.scene);
  const room = useEditorStore((s) => s.room);
  const templates = useEditorStore((s) => s.templates);
  const products = useEditorStore((s) => s.products);
  // The chips' reasons are checked once per settled scene: not again on every press of a coalesced stepper chain.
  const settled = useEditorStore((st) => (st.runSteps || st.dragging ? 'busy' : st.scene));
  const item = scene?.items.find((i) => i.id === id);
  const entry = item ? templates.get(item.productId) : undefined;
  const payload = entry?.revisions.get(entry.currentRev);
  const layout = useMemo(() => (room && scene ? layoutRuns(room, scene, dimsOf(products), templates) : null), [room, scene, products, templates]);
  const l = item?.runId ? layout?.runs.get(item.runId) : undefined;
  const member = l?.members.find((m) => m.item.id === id);
  const config = item?.config;
  // Each standard width checked once per scene: a disabled chip says why (§6.2).
  const widthReasons = useMemo(() => {
    const out = new Map<number, string | null>();
    if (!config || !payload) return out;
    for (const w of payload.params.width.standard ?? []) {
      if (Math.abs(w - config.width) < 1e-6) {
        out.set(w, null);
        continue;
      }
      const r = useEditorStore.getState().resizeModule(id, { width: w }, { preview: true });
      out.set(w, r.ok ? null : kitchenRefusalText(t, r.refusal));
    }
    return out;
  }, [id, settled, payload, t]); // eslint-disable-line react-hooks/exhaustive-deps
  const runId = item?.runId;
  // Which way +t points on screen, as of this scene (the buttons re-read the camera when pressed).
  const sign = room && scene && runId ? runScreenSign(room, scene, templates, runId) : 1;
  const optionReasons = useMemo(() => {
    const out = new Map<string, string | null>();
    if (!config || !payload) return out;
    for (const [key, d] of Object.entries(payload.options)) {
      if (!('values' in d)) continue;
      for (const v of d.values) {
        if (config.options[key] === v || key === 'blindSide') continue;
        const r = useEditorStore.getState().setModuleConfig(id, { options: { [key]: v } }, { preview: true });
        out.set(`${key}:${String(v)}`, r.ok ? null : kitchenRefusalText(t, r.refusal));
      }
    }
    return out;
  }, [id, settled, payload, t]); // eslint-disable-line react-hooks/exhaustive-deps
  return { scene, room, templates, products, item, entry, payload, l, member, config, widthReasons, optionReasons, runId, sign };
}
export type ModuleData = ReturnType<typeof useModuleData>;

const store = () => useEditorStore.getState();
const reportTo = (t: TFunction, onResult: (notice: string | null) => void) => (r: RunActionResult) => onResult(r.ok ? null : kitchenRefusalText(t, r.refusal));

/**
 * The width group of a module sheet: the standard-width chips (a disabled chip names its reason) and the custom ±1 cm stepper with its
 * cm field. `compactRefusals` (09m2, the storage editor) shows ONE line "Bazı genişlikler bu bölüme uymuyor" with the reasons listed once
 * behind a toggle, instead of a sentence under every disabled chip; the kitchen keeps the sentences (default false).
 */
export function ModuleWidthSection({ id, data, onResult, compactRefusals = false }: { id: string; data: ModuleData; onResult: (notice: string | null) => void; compactRefusals?: boolean }) {
  const { t } = useTranslation();
  const ids = useId();
  const [why, setWhy] = useState(false);
  const { config, payload, widthReasons } = data;
  if (!config || !payload) return null;
  const report = reportTo(t, onResult);
  const resize = (size: { width?: number; height?: number; depth?: number }, coalesce = false) => report(store().resizeModule(id, size, { coalesce }));
  const wr = payload.params.width;
  const standard = wr.standard ?? [];
  // The reasons, each once, with the widths that share it.
  const reasons = new Map<string, number[]>();
  if (compactRefusals) for (const w of standard) {
    const r = widthReasons.get(w);
    if (r) reasons.set(r, [...(reasons.get(r) ?? []), w]);
  }
  return (
    <section>
      <h4 id={`${ids}-width`} className="mb-1.5 text-[13px] font-semibold">{t('editor.kitchen.module.width')}</h4>
      {standard.length > 0 && (
        <ChipRadios
          labelledBy={`${ids}-width`}
          value={String(config.width)}
          onChange={(w) => resize({ width: Number(w) })}
          hideReasons={compactRefusals}
          options={standard.map((w) => ({ value: String(w), label: `${cm(w)} cm`, disabled: widthReasons.get(w) ?? null }))}
        />
      )}
      {compactRefusals && reasons.size > 0 && (
        <div className="mt-1.5 text-xs text-ink-700" data-testid="storage-widths-hidden">
          <p>
            {t('editor.storage.editor.widthsHidden')}{' '}
            <button type="button" aria-expanded={why} onClick={() => setWhy((v) => !v)} className="min-h-11 rounded-lg px-1 font-medium text-emerald-700 underline">
              {t('editor.storage.editor.widthsWhy')}
            </button>
          </p>
          {why && (
            <ul className="list-disc space-y-0.5 pl-4">
              {[...reasons].map(([reason, widths]) => (
                <li key={reason}>{widths.map((w) => `${cm(w)} cm`).join(', ')}: {reason}</li>
              ))}
            </ul>
          )}
        </div>
      )}
      {wr.max - wr.min > 1e-6 && (
        <div className="mt-2">
          <p className="mb-1 text-xs text-ink-700">{t('editor.kitchen.module.custom')}</p>
          <Stepper label={t('editor.kitchen.module.width')} value={`${cm(config.width)} cm`} steps={[1]} onStep={(d) => resize({ width: config.width + d / 100 }, true)} testId="kitchen-width-stepper" />
          <label className="mt-1.5 flex items-center gap-2 text-xs text-ink-700">
            {t('editor.kitchen.module.widthCm')}
            <input
              type="number"
              inputMode="numeric"
              min={cm(wr.min)}
              max={cm(wr.max)}
              defaultValue={cm(config.width)}
              key={config.width}
              className="h-11 w-20 rounded-lg border border-ink-200 px-2 text-[13px]"
              onKeyDown={(e) => {
                if (e.key === 'Enter') resize({ width: Number((e.target as HTMLInputElement).value) / 100 });
              }}
              onBlur={(e) => {
                const v = Number(e.target.value) / 100;
                if (Math.abs(v - config.width) > 1e-6) resize({ width: v });
              }}
            />
          </label>
        </div>
      )}
    </section>
  );
}

/** The "Konum" stepper: the module's position along the run, ±1 / 5 cm, named by the side of the screen it moves to. */
export function ModulePositionSection({ id, data, onResult }: { id: string; data: ModuleData; onResult: (notice: string | null) => void }) {
  const { t } = useTranslation();
  const { member, room, scene, templates, runId, sign } = data;
  if (!member) return null;
  const report = reportTo(t, onResult);
  return (
    <section>
      <h4 className="mb-1.5 text-[13px] font-semibold">{t('editor.kitchen.module.position')}</h4>
      <Stepper
        label={t('editor.kitchen.module.position')}
        value={`${cm(member.t0)} cm`}
        valueLabel={t('editor.kitchen.module.positionValue', { cm: cm(member.t0) })}
        steps={[1, 5]}
        screenSign={sign}
        onStep={(d) => {
          // The button is named for a side of the screen: map it to `t` with the camera as it is now.
          const now = room && scene && runId ? runScreenSign(room, scene, templates, runId) : sign;
          report(store().moveModule(id, member.t0 + (d * sign * now) / 100, { coalesce: true }));
        }}
        testId="kitchen-position-stepper"
      />
    </section>
  );
}

/** The module types a module can change to within its line and run kind (empty: nothing to offer). */
export function moduleTypesOf(data: ModuleData): [string, TemplateCatalogEntry][] {
  const { item, entry, l, templates } = data;
  if (!item || !entry || !l) return [];
  return [...templates.entries()].filter(([pid, e]) => pid !== item.productId && e.lineId === entry.lineId && e.lineStatus === 'ACTIVE' && e.available && runKindAccepts(l.run.kind, e.moduleType));
}

/** "Türünü değiştir": the other types of the line as buttons. */
export function ModuleTypeSection({ id, data, onResult }: { id: string; data: ModuleData; onResult: (notice: string | null) => void }) {
  const { t } = useTranslation();
  const types = moduleTypesOf(data);
  if (!types.length) return null;
  const report = reportTo(t, onResult);
  return (
    <section>
      <h4 className="mb-1.5 text-[13px] font-semibold">{t('editor.kitchen.module.changeType')}</h4>
      <ul className="grid grid-cols-2 gap-1.5">
        {types.map(([pid]) => (
          <li key={pid}>
            <button
              type="button"
              className={cn('min-h-11 w-full rounded-lg border border-ink-200 bg-white px-2 py-1.5 text-left text-[13px]', PRESS)}
              onClick={() => report(store().changeModuleTemplate(id, pid))}
            >
              {data.products[pid]?.name ?? pid}
            </button>
          </li>
        ))}
      </ul>
    </section>
  );
}

/** `extra`: the storage module's interior editor (CV3-09 §7.2 step 5, `StorageModuleSheet`), placed under the size group. */
export function KitchenModuleSheet({ id, extra }: { id: string; extra?: ReactNode }) {
  const { t } = useTranslation();
  const data = useModuleData(id);
  const { scene, templates, products, item, entry, payload, l, member, config, optionReasons, runId } = data;
  const close = () => useEditorStore.getState().openKitchenModule(null);
  const [notice, setNotice] = useState<string | null>(null);
  const ids = useId();
  // Review mn8: the sheet follows the selection (a tap on another module retargets it; none left, or the module gone, closes it).
  const selectedId = useEditorStore((st) => st.selectedId);
  const isRunMember = useEditorStore((st) => !!st.scene?.items.find((i) => i.id === st.selectedId && i.runId !== undefined && i.slot === undefined));
  useEffect(() => {
    const st = useEditorStore.getState();
    if (st.kitchenModule !== id) return;
    if (!item) st.openKitchenModule(null);
    else if (selectedId !== id) st.openKitchenModule(selectedId && isRunMember ? selectedId : null);
  }, [id, item, selectedId, isRunMember]);
  if (!item || !config || !entry || !payload || !l) return null;

  const report = (r: RunActionResult) => setNotice(r.ok ? null : kitchenRefusalText(t, r.refusal));
  const s = () => useEditorStore.getState();
  const resize = (size: { width?: number; height?: number; depth?: number }, coalesce = false) => report(s().resizeModule(id, size, { coalesce }));
  const configure = (patch: ModuleConfigPatch, coalesce = false) => report(s().setModuleConfig(id, patch, { coalesce }));
  const { width: wr, height: hr, depth: dr } = payload.params;
  const optionLabel = (key: string, v: string | number | boolean) => t(`editor.kitchen.optionValue.${key}.${String(v)}`, { defaultValue: String(v) });
  const types = moduleTypesOf(data);

  return (
    <div
      className="contents"
      data-kitchen-module
      onKeyDown={(e) => {
        // §6.4 Esc order: the module sheet closes before the kitchen sheet.
        if (e.key !== 'Escape') return;
        e.stopPropagation();
        close();
      }}
    >
      <Sheet title={products[item.productId]?.name ?? t('editor.kitchen.module.title')} onClose={close} testId="kitchen-module-sheet" stacked>
        <div className="space-y-2">
          <Disclosure title={t('editor.kitchen.module.group.size')} defaultOpen testId="kitchen-group-size">
          <ModuleWidthSection id={id} data={data} onResult={setNotice} />
          {hr.max - hr.min > 1e-6 && (
            <section>
              <h4 id={`${ids}-height`} className="mb-1.5 text-[13px] font-semibold">{t('editor.kitchen.module.height')}</h4>
              <ChipRadios
                labelledBy={`${ids}-height`}
                value={String(config.height)}
                onChange={(h) => resize({ height: Number(h) })}
                options={(hr.standard ?? [hr.min, hr.max]).map((h) => ({ value: String(h), label: `${cm(h)} cm` }))}
              />
              {l.run.kind === 'WALL' && <p className="mt-1 text-xs text-ink-700">{t('editor.kitchen.module.topAligned')}</p>}
            </section>
          )}
          {dr.max - dr.min > 1e-6 && (
            <section>
              <h4 className="mb-1.5 text-[13px] font-semibold">{t('editor.kitchen.module.depth')}</h4>
              <Stepper label={t('editor.kitchen.module.depth')} value={`${cm(config.depth)} cm`} steps={[1]} onStep={(d) => resize({ depth: config.depth + d / 100 }, true)} />
            </section>
          )}
          </Disclosure>
          {extra}
          {member && (
            <Disclosure title={t('editor.kitchen.module.group.position')} testId="kitchen-group-position">
            <ModulePositionSection id={id} data={data} onResult={setNotice} />
            </Disclosure>
          )}
          {(Object.entries(payload.options).some(([key, d]) => 'values' in d && key !== 'panelOnly') || LOOK.some((k) => payload.finishKinds.includes(k))) && (
          <Disclosure title={t('editor.kitchen.module.group.more')} testId="kitchen-group-more">
          {Object.entries(payload.options).map(([key, d]) =>
            'values' in d && key !== 'panelOnly' ? (
              <section key={key}>
                <h4 id={`${ids}-o-${key}`} className="mb-1.5 text-[13px] font-semibold">{t(`editor.kitchen.option.${key}`, { defaultValue: key })}</h4>
                {key === 'blindSide' ? (
                  <p className="text-[13px] text-ink-700">{optionLabel(key, config.options[key] as string)} · {t('editor.kitchen.module.blindSideFollows')}</p>
                ) : (
                  <ChipRadios
                    labelledBy={`${ids}-o-${key}`}
                    value={String(config.options[key] ?? d.default ?? d.values[0])}
                    onChange={(v) => {
                      const value = d.values.find((x) => String(x) === v)!;
                      configure({ options: { [key]: value } as PlacedItemConfig['options'] });
                    }}
                    options={d.values.map((v) => ({ value: String(v), label: optionLabel(key, v), disabled: optionReasons.get(`${key}:${String(v)}`) ?? null }))}
                  />
                )}
              </section>
            ) : null,
          )}
          {/* CV3-05a5b: the look chips became summary rows; each opens the option picker (module scope first). */}
          {LOOK.filter((k) => payload.finishKinds.includes(k)).map((kind) => (
            <KitchenLookRow key={kind} target={{ kind, scope: 'module', runId: item.runId, moduleId: id }} />
          ))}
          {l.run.kind === 'BASE' && (
            <KitchenLookRow target={{ kind: 'worktop', scope: 'run', runId: item.runId }} title={t('editor.kitchen.picker.entry.worktopRun')} />
          )}
          </Disclosure>
          )}
          {types.length > 0 && (
            <Disclosure title={t('editor.kitchen.module.group.type')} testId="kitchen-group-type">
            <ModuleTypeSection id={id} data={data} onResult={setNotice} />
            </Disclosure>
          )}
          {/* Review mn9: shown here; spoken once, by the announcer (the store's `runNotice`), not by a second live region. */}
          <p className="min-h-5 text-[13px] text-warning-700" data-testid="kitchen-module-notice">
            {notice}
          </p>
        </div>
      </Sheet>
    </div>
  );
}
