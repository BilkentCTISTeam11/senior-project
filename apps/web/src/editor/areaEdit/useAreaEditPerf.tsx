import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useAreaEdit } from '../areaEdit.store';
import { selectArea } from './areaEditActions';

/**
 * LV-8b §3 measurement harness behind `?areaPerf=1` (a development / staging build only, never a production build:
 * `import.meta.env.DEV` or `VITE_AREA_PERF=1`). The button "Ölç" runs a SCRIPTED drag on the loaded room through the real handle
 * elements (synthetic PointerEvents at 60 Hz along a fixed path: a corner / vertex, a step-line end) and prints ONE JSON
 * (frame delta p50 / p95 / max, long tasks, release ms). No network: the JSON is only shown on screen and logged to the console.
 */
export function perfEnabled(search: string = typeof window === 'undefined' ? '' : window.location.search): boolean {
  const on = import.meta.env.DEV || (import.meta.env.VITE_AREA_PERF as string | undefined) === '1';
  return on && new URLSearchParams(search).get('areaPerf') === '1';
}

export interface PerfRun {
  handle: string;
  moves: number;
  frameMs: { p50: number; p95: number; max: number };
  longTasks: number;
  releaseMs: number;
}
export interface PerfReport {
  userAgent: string;
  areas: { raised: number; ceiling: number };
  runs: PerfRun[];
}

const pct = (sorted: number[], q: number) => (sorted.length === 0 ? 0 : sorted[Math.min(sorted.length - 1, Math.floor(q * sorted.length))]!);
const nextFrame = () => new Promise<number>((resolve) => (typeof requestAnimationFrame === 'function' ? requestAnimationFrame(resolve) : setTimeout(() => resolve(performance.now()), 16)));

/** Drags the handle element `el` along a small circle (`moves` events), then releases; one frame measured per move. */
export async function scriptedDrag(el: Element, moves: number, radiusPx = 24): Promise<PerfRun> {
  const rect = el.getBoundingClientRect();
  const cx = rect.left + rect.width / 2;
  const cy = rect.top + rect.height / 2;
  const fire = (type: string, x: number, y: number) =>
    el.dispatchEvent(
      typeof PointerEvent === 'function'
        ? new PointerEvent(type, { bubbles: true, cancelable: true, pointerId: 901, pointerType: 'mouse', isPrimary: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y })
        : Object.assign(new MouseEvent(type, { bubbles: true, cancelable: true, button: 0, buttons: type === 'pointerup' ? 0 : 1, clientX: x, clientY: y }), { pointerId: 901, pointerType: 'mouse', isPrimary: true }),
    );
  let longTasks = 0;
  const observer = (() => {
    try {
      const o = new PerformanceObserver((list) => (longTasks += list.getEntries().length));
      o.observe({ entryTypes: ['longtask'] });
      return o;
    } catch {
      return null; // long tasks are not observable here (jsdom, an old WebView): the count stays 0
    }
  })();
  const deltas: number[] = [];
  fire('pointerdown', cx, cy);
  let last = performance.now();
  for (let i = 1; i <= moves; i++) {
    const a = (i / moves) * Math.PI * 2;
    fire('pointermove', cx + Math.sin(a) * radiusPx, cy + (1 - Math.cos(a)) * radiusPx);
    const now = await nextFrame();
    deltas.push(now - last);
    last = now;
  }
  const t0 = performance.now();
  fire('pointerup', cx, cy);
  await nextFrame();
  await nextFrame();
  const releaseMs = performance.now() - t0;
  observer?.disconnect();
  const sorted = [...deltas].sort((x, y) => x - y);
  const round = (v: number) => Math.round(v * 10) / 10;
  return { handle: el.getAttribute('data-handle') ?? '', moves, frameMs: { p50: round(pct(sorted, 0.5)), p95: round(pct(sorted, 0.95)), max: round(sorted[sorted.length - 1] ?? 0) }, longTasks, releaseMs: round(releaseMs) };
}

/** The scripted sequence: the first corner / vertex handle, then a step-line end if the zone has one (3 x 120 moves by default). */
export async function runPerf(root: ParentNode, moves = 120): Promise<PerfReport> {
  const s = useAreaEdit.getState();
  if (!s.selected && s.draftRoom) {
    const first = s.draftRoom.raisedAreas[0] ? { kind: 'raised' as const, id: s.draftRoom.raisedAreas[0].id } : s.draftRoom.ceilingAreas[0] ? { kind: 'ceiling' as const, id: s.draftRoom.ceilingAreas[0].id } : null;
    selectArea(first);
    await nextFrame();
  }
  const runs: PerfRun[] = [];
  for (const type of ['corner', 'vertex', 'end']) {
    const el = root.querySelector(`[data-testid="area-handle"][data-type="${type}"]`);
    if (el) runs.push(await scriptedDrag(el, moves));
  }
  const room = useAreaEdit.getState().draftRoom;
  return { userAgent: typeof navigator === 'undefined' ? '' : navigator.userAgent, areas: { raised: room?.raisedAreas.length ?? 0, ceiling: room?.ceilingAreas.length ?? 0 }, runs };
}

export function AreaEditPerfPanel() {
  const { t } = useTranslation();
  const [json, setJson] = useState('');
  const [busy, setBusy] = useState(false);
  return (
    <div className="pointer-events-auto rounded-2xl bg-ink-50/95 p-2 text-xs shadow" data-testid="area-perf-panel">
      <button
        type="button"
        className="min-h-11 min-w-11 rounded-xl border border-ink-200 bg-white px-3 font-semibold"
        disabled={busy}
        data-testid="area-perf-run"
        onClick={async () => {
          setBusy(true);
          try {
            const report = await runPerf(document);
            const text = JSON.stringify(report);
            console.info('[areaPerf]', text);
            setJson(text);
          } finally {
            setBusy(false);
          }
        }}
      >
        {t('editor.areaEdit.perfRun')}
      </button>
      {json && (
        <pre className="mt-2 max-h-40 overflow-auto whitespace-pre-wrap break-all" data-testid="area-perf-result">
          {json}
        </pre>
      )}
    </div>
  );
}
