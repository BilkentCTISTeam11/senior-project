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
}

const defaultFetchText = async (url: string): Promise<string> => {
  const r = await fetch(url);
  if (!r.ok) throw new Error(`IES HTTP ${r.status}`);
  return r.text();
};

function withTimeout<T>(promise: Promise<T>, ms: number): Promise<T> {
  return new Promise<T>((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('IES resolve timed out')), ms);
    promise.then(
      (v) => {
        clearTimeout(timer);
        resolve(v);
      },
      (e: unknown) => {
        clearTimeout(timer);
        reject(e instanceof Error ? e : new Error(String(e)));
      },
    );
  });
}

export async function resolveIesMapsForLights(lights: readonly RenderLight[], deps: IesResolveDeps = {}): Promise<Map<string, ParsedIesProfile>> {
  const out = new Map<string, ParsedIesProfile>();
  const wanted = lights.filter((l) => l.lumens > 0 && (l.customIesUrl || l.profileId));
  if (wanted.length === 0) return out;
  const fetchText = deps.fetchIesText ?? defaultFetchText;
  const deadline = Date.now() + (deps.timeoutMs ?? IES_RESOLVE_TIMEOUT_MS);
  const left = () => Math.max(1, deadline - Date.now());
  let urlByProfileId = new Map<string, string>();
  if (wanted.some((l) => !l.customIesUrl && l.profileId)) {
    try {
      const catalogue = await withTimeout((deps.fetchCatalogue ?? fetchLightProfiles)(), left());
      urlByProfileId = new Map(catalogue.profiles.flatMap((p) => (p.iesUrl ? [[p.id, p.iesUrl] as const] : [])));
    } catch {
      // No catalogue: lights with a custom IES url still resolve; the rest keep the analytic cone.
    }
  }
  const textCache = new Map<string, Promise<string>>();
  const seen = new Set<string>();
  for (const light of wanted) {
    if (seen.has(light.id)) continue;
    seen.add(light.id);
    const url = light.customIesUrl ?? (light.profileId ? urlByProfileId.get(light.profileId) ?? null : null);
    if (!url) continue;
    try {
      let text = textCache.get(url);
      if (!text) textCache.set(url, (text = fetchText(url)));
      // S7-03 (B-3): the yaw from light.axis orients an asymmetric 2D profile.
      const yawDeg = (Math.atan2(light.axis[2], light.axis[0]) * 180) / Math.PI;
      out.set(light.id, parseIesToTexture(await withTimeout(text, left()), yawDeg));
    } catch {
      // Fetch, parse or time-out failure: this light keeps its analytic cone.
    }
  }
  return out;
}

/** Frees the maps' GPU textures (each map is its own texture, even when two lights share a profile). */
export function disposeIesMaps(maps: ReadonlyMap<string, ParsedIesProfile> | undefined): void {
  if (!maps) return;
  for (const p of maps.values()) p.texture.dispose();
}
