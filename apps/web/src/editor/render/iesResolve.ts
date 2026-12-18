import { Matrix4, Vector3 } from 'three';
import type { RenderLight } from '@keyif/scene-engine';
import { fetchLightProfiles } from '../lightProfiles.api';
import { parseIesToTexture, type ParsedIesProfile } from './iesTexture';

/**
 * LV-9 Faz 1c: the IES photometric maps of a light inventory, keyed by `RenderLight.id`. Shared by the bake (S7-03) and, from LV-9, the
 * Render view, so a downlight with a profile throws the same beam in both. A light whose profile cannot be fetched or parsed in time
 * keeps its analytic cone (never an error): `IES_RESOLVE_TIMEOUT_MS` bounds the whole resolve so Render never waits long on the network.
 */
export const IES_RESOLVE_TIMEOUT_MS = 3000;

export interface IesResolveDeps {
  fetchIesText?: (url: string) => Promise<string>;
  fetchCatalogue?: typeof fetchLightProfiles;
  timeoutMs?: number;
  signal?: AbortSignal;
}

const MAX_IES_BYTES = 4_194_304;

const defaultFetchText = async (url: string, signal?: AbortSignal): Promise<string> => {
  const r = await fetch(url, { signal });
  if (!r.ok) throw new Error(`IES HTTP ${r.status}`);
  if (Number(r.headers?.get('content-length')) > MAX_IES_BYTES) {
    void r.body?.cancel().catch(() => undefined);
    throw new Error('IES file too large');
  }
  // Compressed and chunked responses can outgrow a small (or absent) content-length header.
  if (!r.body) return r.text();
  const reader = r.body.getReader();
  const decoder = new TextDecoder();
  let text = '';
  let bytes = 0;
  try {
    for (;;) {
      const { value, done } = await reader.read();
      if (done) return text + decoder.decode();
      bytes += value.byteLength;
      if (bytes > MAX_IES_BYTES) {
        void reader.cancel().catch(() => undefined);
        throw new Error('IES file too large');
      }
      text += decoder.decode(value, { stream: true });
    }
  } finally {
    reader.releaseLock();
  }
};

export function worldToIes(light: Pick<RenderLight, 'direction' | 'iesDirection'>): Matrix4 {
  return new Matrix4().lookAt(new Vector3(), new Vector3(...(light.iesDirection ?? light.direction)), new Vector3(0, 1, 0)).transpose();
}

/** Match the tracer's lookAt(eye,target,+Y) basis, including vertical beams and wall fixtures. */
export function iesYawDeg(light: Pick<RenderLight, 'axis' | 'direction' | 'iesDirection'>): number {
  const local = new Vector3(...light.axis).applyMatrix4(worldToIes(light));
  return Math.atan2(local.y, local.x) * 180 / Math.PI;
}

function untilAbort<T>(work: Promise<T>, signal: AbortSignal): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const abort = () => reject(new Error('IES request cancelled or timed out'));
    const remove = () => signal.removeEventListener('abort', abort);
    if (signal.aborted) abort();
    else signal.addEventListener('abort', abort, { once: true });
    work.then((value) => { remove(); resolve(value); }, (error: unknown) => { remove(); reject(error); });
  });
}

export async function resolveIesMapsForLights(lights: readonly RenderLight[], deps: IesResolveDeps = {}): Promise<Map<string, ParsedIesProfile>> {
  const out = new Map<string, ParsedIesProfile>();
  const wanted = lights.filter((l) => l.lumens > 0 && (l.customIesUrl || l.profileId));
  if (wanted.length === 0) return out;
  if (deps.signal?.aborted) return out;
  const controller = new AbortController();
  const { signal } = controller;
  const cancel = () => controller.abort();
  const timer = setTimeout(cancel, deps.timeoutMs ?? IES_RESOLVE_TIMEOUT_MS);
  deps.signal?.addEventListener('abort', cancel, { once: true });
  try {
    const profiles = (async () => {
      const urls = new Map<string, string>();
      if (wanted.some((l) => !l.customIesUrl && l.profileId)) {
        try {
          const catalogue = await untilAbort((deps.fetchCatalogue ?? fetchLightProfiles)(), signal);
          for (const p of catalogue.profiles) if (p.iesUrl) urls.set(p.id, p.iesUrl);
        } catch {
          // A manufacturer URL works independently of the catalogue.
        }
      }
      return urls;
    })();
    const text = new Map<string, Promise<string>>();
    const parsed = new Map<string, ParsedIesProfile>();
    const seen = new Set<string>();
    // Give direct manufacturer URLs a chance even when the catalogue is slow.
    const queue = [...wanted].sort((a, b) => Number(!!b.customIesUrl) - Number(!!a.customIesUrl));
    let next = 0;
    const load = async () => {
      while (next < queue.length && !signal.aborted) {
        const light = queue[next++]!;
        if (seen.has(light.id)) continue;
        seen.add(light.id);
        try {
          const url = light.customIesUrl ?? (await profiles).get(light.profileId ?? '');
          if (!url || signal.aborted) continue;
          let pending = text.get(url);
          if (!pending) {
            pending = untilAbort(deps.fetchIesText ? deps.fetchIesText(url) : defaultFetchText(url, signal), signal);
            text.set(url, pending);
          }
          const content = await pending;
          if (signal.aborted) continue;
          const yaw = Math.round(iesYawDeg(light));
          const key = JSON.stringify([url, yaw]);
          let map = parsed.get(key);
          if (!map) {
            map = parseIesToTexture(content, yaw);
            parsed.set(key, map);
          }
          out.set(light.id, map);
        } catch {
          // Invalid or unavailable maps use an analytic fallback, reported to the user by the caller.
        }
      }
    };
    await Promise.all(Array.from({ length: Math.min(queue.length, 6) }, load));
  } finally {
    clearTimeout(timer);
    deps.signal?.removeEventListener('abort', cancel);
  }
  return out;
}

/** A URL at a given orientation shares its texture across fixtures. Free it once. */
export function disposeIesMaps(maps: ReadonlyMap<string, ParsedIesProfile> | undefined): void {
  if (!maps) return;
  for (const p of new Set(maps.values())) p.texture.dispose();
}
