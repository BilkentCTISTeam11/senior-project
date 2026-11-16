import { useEffect, useMemo, useRef, useState } from 'react';
import { useSearchParams } from 'react-router';
import { Button } from '../components/ui/Button';
import { rendererStats, type RendererStats } from '../embed/rendererStats';
import { summarizeFps } from '../embed/PerfMeter';
import { BuildingMassView } from './BuildingView3D';
import {
  createFpsSampler, measureProxies, ORBIT_SECONDS, parsePerfQuery, perfBody, perfLevels, PROXY_LIMITS, profileLabel, resultLine, startOrbit,
  type HardProxies, type OrbitHandle, type PerfProfile, type PerfResult,
} from './buildingPerf';
import { copyText, defaultResolveCamera } from './buildingPerfDom';

/**
 * P3-8a Rev 3 R3-9 (`/dev/building-perf`, development builds only, see `buildingPerfRoutes.ts`): the synthetic building straight into
 * `BuildingMassView`, no API and no database, with the hard proxies of R3.7 beside the canvas and an automatic orbit so the fps window is
 * valid (an idle reading under a demand loop is not: the page forces `?perf=1`, which is also what makes the view render continuously).
 * The page is dev tooling: its texts are Turkish literals on purpose and it is not in the locale files.
 */

/** The first measurement is the cold one; React's StrictMode runs a render twice in dev, which would otherwise report the warm second. */
const proxyCache = new Map<string, HardProxies>();
const proxiesOf = (key: string, build: () => HardProxies): HardProxies => {
  let p = proxyCache.get(key);
  if (!p) {
    p = build();
    proxyCache.set(key, p);
  }
  return p;
};

type Run = { kind: 'idle' } | { kind: 'running'; left: number };

const verdict = (ok: boolean): string => (ok ? 'tamam' : 'AŞIYOR');

function Row({ id, label, children }: { id: string; label: string; children: string }) {
  return (
    <div className="flex flex-wrap justify-between gap-x-3">
      <dt className="text-ink-500">{label}</dt>
      <dd data-testid={id} className="font-mono text-ink-900">{children}</dd>
    </div>
  );
}

interface PanelProps {
  profile: PerfProfile;
  proxies: HardProxies;
  resolveCamera: () => OrbitHandle | null;
}

/** The proxies, the orbit run and the result. Its own state (the countdown ticks once a second) never re-renders the view next to it. */
function PerfPanel({ profile, proxies, resolveCamera }: PanelProps) {
  const [run, setRun] = useState<Run>({ kind: 'idle' });
  const [live, setLive] = useState<RendererStats | null>(null);
  const [result, setResult] = useState<PerfResult | null>(null);
  const [note, setNote] = useState('');
  const [hint, setHint] = useState<string | null>(null);
  const [copyStatus, setCopyStatus] = useState<string | null>(null);
  const field = useRef<HTMLTextAreaElement>(null);
  const active = useRef<{ stop: (partial: boolean) => void; abort: () => void } | null>(null);

  // The renderer numbers of the last frame exist on the dev server only (`MODE === 'development'`); elsewhere the engine's stand in.
  useEffect(() => {
    const id = setInterval(() => {
      const s = rendererStats.current;
      setLive((prev) => (s ? (prev && prev.calls === s.calls && prev.triangles === s.triangles ? prev : { ...s }) : null));
    }, 1000);
    return () => clearInterval(id);
  }, []);
  useEffect(() => () => active.current?.abort(), []);

  const start = () => {
    setResult(null);
    setCopyStatus(null);
    const handle = resolveCamera();
    setHint(handle ? null : 'Kamera bulunamadı: 60 saniye boyunca görünümü elle döndürüp yakınlaştırın; süre yine de ölçülür.');
    const orbit = handle ? startOrbit(handle) : null;
    let t0: number | null = null;
    let sampler: ReturnType<typeof createFpsSampler> | null = null;
    let raf = 0;
    let done = false;
    const end = (partial: boolean, save: boolean) => {
      if (done) return;
      done = true;
      cancelAnimationFrame(raf);
      orbit?.restore();
      active.current = null;
      if (!save) return;
      setRun({ kind: 'idle' });
      const buckets = sampler?.buckets ?? [];
      if (buckets.length === 0) {
        setHint('Sonuç yok: ilk saniye dolmadan durduruldu.');
        return;
      }
      const fps = summarizeFps(buckets);
      const stats = rendererStats.current;
      setResult({
        profile, p50: fps.p50, p10: fps.p10, avg: fps.avg, seconds: buckets.length, partial,
        draws: stats ? stats.calls : proxies.draws, triangles: stats ? stats.triangles : proxies.triangles, source: stats ? 'renderer' : 'engine',
        buildMs: proxies.buildMs, jsonBytes: proxies.jsonBytes, pickMs: proxies.pickMs,
        note: '', userAgent: navigator.userAgent, date: new Date().toISOString().slice(0, 10),
      });
    };
    active.current = { stop: (partial) => end(partial, true), abort: () => end(true, false) };
    const tick = (now: number) => {
      t0 ??= now;
      sampler ??= createFpsSampler(now);
      orbit?.step((now - t0) / 1000);
      if (sampler.tick(now)) {
        const left = ORBIT_SECONDS - sampler.buckets.length;
        // The window is 60 valid one-second buckets (a hidden tab drops buckets and so extends the run), with a hard stop at twice that.
        if (left <= 0) {
          end(false, true);
          return;
        }
        setRun({ kind: 'running', left });
      }
      if ((now - t0) / 1000 >= ORBIT_SECONDS * 2) {
        end(true, true);
        return;
      }
      raf = requestAnimationFrame(tick);
    };
    setRun({ kind: 'running', left: ORBIT_SECONDS });
    raf = requestAnimationFrame(tick);
  };

  const running = run.kind === 'running';
  const line = result ? resultLine({ ...result, note }) : '';
  const source = live ? 'renderer' : 'motor';
  const draws = live ? live.calls : proxies.draws;
  const triangles = live ? live.triangles : proxies.triangles;
  const L = PROXY_LIMITS;

  return (
    <aside aria-label="Sert vekiller" className="space-y-3 rounded-xl border border-ink-200 bg-white p-3 text-sm">
      <p className="rounded bg-ink-50 px-2 py-1 text-xs text-ink-700">Yalnızca geliştirme sürümünde var; üretim derlemesinde bu sayfa yok.</p>
      <dl className="space-y-1">
        <Row id="proxy-unitlevels" label="Daire x kat (prizma)">{String(proxies.unitLevels)}</Row>
        <Row id="proxy-draws" label="Çizim çağrısı">{`${draws} (${source}) · sınır ≤ ${L.draws} · ${verdict(draws <= L.draws)}`}</Row>
        <Row id="proxy-triangles" label="Üçgen">{`${triangles} (${source}) · sınır ≤ ${L.triangles} · ${verdict(triangles <= L.triangles)}`}</Row>
        <Row id="proxy-build" label="Geometri kurma (soğuk)">{`${proxies.buildMs.toFixed(1)} ms · CI sınırı ≤ ${L.buildMs} ms`}</Row>
        <Row id="proxy-json" label="Gövde JSON">{`${(proxies.jsonBytes / 1000).toFixed(1)} kB · sınır ≤ ${L.jsonBytes / 1000} kB · ${verdict(proxies.jsonBytes <= L.jsonBytes)}`}</Row>
        <Row id="proxy-pick" label="Seçim (en yavaş dokunuş)">{`${proxies.pickMs.toFixed(2)} ms · CI sınırı ≤ ${L.pickMs} ms`}</Row>
      </dl>
      <p className="text-xs text-ink-500">
        Çizim çağrısı ve üçgen: sayfa geliştirme sunucusunda açıksa son karenin <code>renderer.info</code> değeri, değilse motorun mesh sayısı + zemin ve pusula.
        Soldaki üstteki kutu son 20 saniyeyi gösterir; aşağıdaki sonuç tüm 60 saniyeyi.
      </p>
      <div className="space-y-2 border-t border-ink-200 pt-3">
        <label className="block text-xs text-ink-700">
          Cihaz notu (model, iOS, mod)
          <input
            aria-label="Cihaz notu"
            className="mt-1 h-9 w-full rounded-lg border border-ink-200 bg-white px-2 text-sm"
            value={note}
            onChange={(e) => setNote(e.target.value)}
            placeholder="iPhone 15, iOS 18.1, Düşük Güç"
          />
        </label>
        <div className="flex flex-wrap items-center gap-2">
          <Button size="sm" disabled={running} onClick={start}>Otomatik döndür</Button>
          {running && <Button size="sm" variant="secondary" onClick={() => active.current?.stop(true)}>Durdur</Button>}
          {running && <span data-testid="perf-countdown" role="timer" aria-live="off" className="font-mono">{run.left} s</span>}
        </div>
        <p className="text-xs text-ink-500">60 saniye boyunca yavaş döner ve yakınlaşıp uzaklaşır. Ölçüm bitene kadar sekmeyi ve ekranı açık tutun, başka işlem yapmayın.</p>
        {hint && <p data-testid="perf-note" role="status" className="text-xs text-warning-600">{hint}</p>}
      </div>
      {result ? (
        <div data-testid="perf-result" className="space-y-2 border-t border-ink-200 pt-3">
          <p data-testid="perf-fps" className="font-mono">p50 {result.p50} · p10 {result.p10} · ort. {result.avg}</p>
          <p data-testid="perf-seconds" className="text-xs text-ink-500">{result.partial ? `KISMİ: ${result.seconds} s` : `${result.seconds} s`} ölçüldü</p>
          <textarea
            ref={field}
            data-testid="perf-line"
            aria-label="Sonuç satırı"
            readOnly
            rows={5}
            value={line}
            className="w-full rounded-lg border border-ink-200 bg-ink-50 p-2 font-mono text-[11px]"
          />
          <div className="flex flex-wrap items-center gap-2">
            <Button
              size="sm"
              variant="secondary"
              onClick={() => {
                setCopyStatus(null);
                void copyText(line, field.current).then((r) => setCopyStatus(r === 'copied' ? 'Kopyalandı.' : 'Panoya yazılamadı; metin seçildi, elle kopyalayın.'));
              }}
            >
              Sonucu kopyala
            </Button>
            {copyStatus && <span data-testid="perf-copy-status" role="status" className="text-xs text-ink-700">{copyStatus}</span>}
          </div>
        </div>
      ) : (
        <Button size="sm" variant="secondary" disabled>Sonucu kopyala</Button>
      )}
    </aside>
  );
}

function PerfBody({ profile, resolveCamera }: { profile: PerfProfile; resolveCamera: () => OrbitHandle | null }) {
  const label = profileLabel(profile);
  const body = useMemo(() => perfBody(profile), [profile]);
  const levels = useMemo(() => perfLevels(body), [body]);
  const proxies = useMemo(() => proxiesOf(label, () => measureProxies(body)), [label, body]);
  return (
    <div data-testid="building-perf" className="mx-auto max-w-6xl space-y-4 p-4">
      <header className="space-y-1">
        <h1 className="text-lg font-semibold text-ink-950">Bina 3B performans sayfası</h1>
        <p data-testid="perf-profile" className="font-mono text-sm text-ink-700">{label}</p>
        <p className="text-xs text-ink-500">
          Adres: <code>?units=50&amp;levels=8&amp;vertices=32&amp;stacked=0&amp;seed=1</code> (vertices yok: 12-20; stacked=1: her daire her katta; perf=1 otomatik eklenir).
        </p>
      </header>
      <div className="grid gap-4 lg:grid-cols-[minmax(0,1fr)_22rem]">
        {/* A north angle is passed so the compass (the view's second extra draw) is part of the load. */}
        <BuildingMassView body={body} levels={levels} northAngle={0} />
        <PerfPanel profile={profile} proxies={proxies} resolveCamera={resolveCamera} />
      </div>
    </div>
  );
}

export default function BuildingPerfPage({ resolveCamera = defaultResolveCamera }: { resolveCamera?: () => OrbitHandle | null }) {
  const [params, setParams] = useSearchParams();
  const hasPerf = params.get('perf') === '1';
  // Without `perf=1` the view runs a demand loop: a camera moved from outside would not render and every fps reading would be invalid.
  useEffect(() => {
    if (hasPerf) return;
    const next = new URLSearchParams(params);
    next.set('perf', '1');
    setParams(next, { replace: true });
  }, [hasPerf, params, setParams]);
  const key = JSON.stringify(parsePerfQuery(params));
  const profile = useMemo(() => JSON.parse(key) as PerfProfile, [key]);
  return hasPerf ? <PerfBody profile={profile} resolveCamera={resolveCamera} /> : null;
}
