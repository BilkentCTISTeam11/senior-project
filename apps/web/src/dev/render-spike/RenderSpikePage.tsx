import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { StandIn } from './StandIn';
import { runSpike, type SpikeOptions, type SpikeResult, type StandInControl } from './spikeRun';

/**
 * LV-8i 8i-1a spike page (dev only, /dev/render-spike). No API, no login: everything is built locally.
 * Query: ?auto=1 starts the run on load; ?seconds=20 ?cycles=10 ?budget=500000 ?sky=0 ?denoise=0 tune it.
 * Result: window.__renderSpike and <pre id="render-spike-result">.
 */

function readOptions(search: string): { options: SpikeOptions; auto: boolean } {
  const q = new URLSearchParams(search);
  const num = (key: string, fallback: number) => {
    const v = Number(q.get(key));
    return Number.isFinite(v) && v > 0 ? v : fallback;
  };
  return {
    auto: q.get('auto') === '1',
    options: {
      seconds: num('seconds', 20),
      cycles: Math.round(num('cycles', 10)),
      frameBudget: Math.round(num('budget', 500_000)),
      withSky: q.get('sky') !== '0',
      denoise: q.get('denoise') !== '0',
      width: 1280,
      height: 720,
    },
  };
}

interface ImageSlot {
  label: string;
  url: string;
}

export function RenderSpikePage() {
  const { options, auto } = useMemo(() => readOptions(window.location.search), []);
  const standInRef = useRef<StandInControl | null>(null);
  const mountRef = useRef<HTMLDivElement>(null);
  const runningRef = useRef(false);
  const autoStartedRef = useRef(false);
  const [ready, setReady] = useState(false);
  const [running, setRunning] = useState(false);
  const [status, setStatus] = useState('Stand-in loading.');
  const [resultText, setResultText] = useState('');
  const [images, setImages] = useState<ImageSlot[]>([]);
  const [fps, setFps] = useState<number | null>(null);
  const [hasGpu] = useState(() => 'gpu' in navigator);

  // Rolling frame rate of the stand-in, refreshed twice a second.
  useEffect(() => {
    let last = { t: performance.now(), f: 0 };
    const id = window.setInterval(() => {
      const control = standInRef.current;
      if (!control) return;
      const now = performance.now();
      const f = control.frames();
      const rate = ((f - last.f) / (now - last.t)) * 1000;
      last = { t: now, f };
      setFps(Number(rate.toFixed(1)));
    }, 500);
    return () => window.clearInterval(id);
  }, []);

  const run = useCallback(async () => {
    const standIn = standInRef.current;
    if (!standIn || runningRef.current) return;
    runningRef.current = true;
    setRunning(true);
    const publish = (r: SpikeResult) => {
      (window as unknown as { __renderSpike?: SpikeResult }).__renderSpike = r;
      setResultText(JSON.stringify(r, null, 2));
    };
    try {
      await runSpike({
        standIn,
        mount: mountRef.current,
        options,
        status: setStatus,
        publish,
        setImage: (label, url) => setImages((prev) => [...prev.filter((i) => i.label !== label), { label, url }]),
        clearImages: () => setImages([]),
      });
    } catch (e) {
      const m = e instanceof Error ? e.message : String(e);
      console.error('[render-spike] run crashed', e);
      setStatus(`run crashed: ${m}`);
    } finally {
      runningRef.current = false;
      setRunning(false);
    }
  }, [options]);

  useEffect(() => {
    if (ready && auto && !autoStartedRef.current) {
      autoStartedRef.current = true;
      void run();
    }
  }, [ready, auto, run]);

  const onReady = useCallback((control: StandInControl) => {
    standInRef.current = control;
    setReady(true);
    setStatus('Stand-in ready. Press "Run spike" (or open with ?auto=1).');
  }, []);

  return (
    <main className="mx-auto max-w-5xl space-y-4 p-4 text-sm">
      <h1 className="text-xl font-semibold">8i-1a render spike (dev only)</h1>
      <p>
        Needs a WebGPU browser (recent desktop Chrome or Safari 26). Nothing here talks to the API or to any other host. The run takes about
        two to three minutes: calibration (3 lights), a 1280x720 render of up to {options.seconds} s, denoise, {options.cycles} open/close cycles.
        Keep this tab in the foreground. WebGPU available in this browser: <b>{hasGpu ? 'navigator.gpu present' : 'no navigator.gpu, the run will report that'}</b>.
      </p>
      <div className="flex flex-wrap items-center gap-3">
        <button
          type="button"
          onClick={() => void run()}
          disabled={!ready || running}
          className="rounded bg-black px-4 py-2 text-white disabled:opacity-40"
        >
          Run spike
        </button>
        <span id="render-spike-status">{status}</span>
        <span>
          Stand-in FPS: <b id="render-spike-fps">{fps === null ? '-' : fps}</b>
        </span>
      </div>

      <div className="grid gap-4 md:grid-cols-2">
        <section>
          <h2 className="mb-1 font-medium">Editor stand-in (WebGL, R3F)</h2>
          <div className="aspect-video w-full max-w-[640px] overflow-hidden rounded border">
            <StandIn onReady={onReady} />
          </div>
        </section>
        <section>
          <h2 className="mb-1 font-medium">Tracer canvas (live during a run)</h2>
          <div ref={mountRef} className="min-h-[120px] rounded border bg-neutral-100" />
        </section>
      </div>

      <section className="space-y-2">
        <h2 className="font-medium">Images</h2>
        <div className="grid gap-3 md:grid-cols-2">
          {images.map((img) => (
            <figure key={img.label} className="space-y-1">
              <img src={img.url} alt={img.label} className="w-full rounded border" />
              <figcaption className="text-xs">{img.label}</figcaption>
            </figure>
          ))}
        </div>
      </section>

      <section>
        <h2 className="mb-1 font-medium">Result (also in window.__renderSpike)</h2>
        <pre id="render-spike-result" className="max-h-[60vh] overflow-auto rounded border bg-neutral-50 p-2 text-xs">
          {resultText}
        </pre>
      </section>
    </main>
  );
}
