// Build side of the VSL slot (handoff §3, spec §3.2): validates the scene JSON, renders the slot markup (poster = first
// scene, every scene layer, controls, inlined data, transcript), writes the WebVTT file, and swaps to a plain <video>
// when the real MP4 exists.
import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { toVtt } from '../src/vsl/timeline.ts';
import {
  MOVES,
  type Move,
  type PlayerData,
  type Scene,
  TITLE_REFS,
  type Visual,
  type VslScript,
} from '../src/vsl/types.ts';
import { attrs, esc, jsonScript } from './html.ts';
import { type Dict } from './i18n.ts';
import { type Lang, type PageId } from './routes.ts';
import { picture, type ShotIndex, SLOTS } from './shots.ts';

const CLIP_VIDEO = ['mp4', 'webm'] as const;
const CLIP_IMAGE = ['webp', 'jpg', 'png'] as const;

function fail(file: string, msg: string): never {
  throw new Error(`${file}: ${msg}`);
}

/** Type guard + timeline checks; throws with the file name on the first problem (the build fails). */
export function validateScript(value: unknown, file: string, page: PageId): VslScript {
  const v = value as Partial<VslScript>;
  if (!v || typeof v !== 'object') fail(file, 'not an object');
  if (v.id !== page) fail(file, `id must be "${page}"`);
  if (typeof v.durationSec !== 'number' || v.durationSec <= 0)
    fail(file, 'durationSec must be a positive number');
  if (
    v.voiceover !== undefined &&
    (typeof v.voiceover !== 'string' || v.voiceover.startsWith('/') || v.voiceover.includes('..'))
  )
    fail(file, 'voiceover must be a relative path under public/');
  if (!Array.isArray(v.scenes) || v.scenes.length === 0)
    fail(file, 'scenes must be a non-empty array');
  const shotIds = new Set(SLOTS.map((s) => s.id));
  const ids = new Set<string>();
  let expectStart = 0;
  for (const s of v.scenes as Scene[]) {
    if (!s || typeof s !== 'object') fail(file, 'every scene must be an object');
    const where = `scene ${s?.id ?? '?'}`;
    if (typeof s.id !== 'string' || ids.has(s.id)) fail(file, `${where}: id missing or duplicated`);
    ids.add(s.id);
    if (typeof s.start !== 'number' || typeof s.end !== 'number')
      fail(file, `${where}: start/end must be numbers`);
    if (Math.abs(s.start - expectStart) > 1e-6)
      fail(file, `${where}: starts at ${s.start}, expected ${expectStart} (gap or overlap)`);
    if (s.end <= s.start) fail(file, `${where}: end must be after start`);
    expectStart = s.end;
    if (typeof s.caption !== 'string' || typeof s.vo !== 'string')
      fail(file, `${where}: caption and vo must be strings`);
    const vis = s.visual as Visual;
    if (!vis || typeof vis !== 'object') fail(file, `${where}: visual missing`);
    if (vis.move !== undefined && !MOVES.includes(vis.move))
      fail(file, `${where}: unknown move "${vis.move}"`);
    switch (vis.kind) {
      case 'shot':
        if (!shotIds.has(vis.ref)) fail(file, `${where}: unknown shot "${vis.ref}"`);
        break;
      case 'screen':
        if (typeof vis.ref !== 'string' || !/^[a-z0-9-]+$/.test(vis.ref))
          fail(file, `${where}: screen ref must be kebab-case`);
        if (vis.shot !== undefined && !shotIds.has(vis.shot))
          fail(file, `${where}: unknown fallback shot "${vis.shot}"`);
        break;
      case 'title':
        if (!TITLE_REFS.includes(vis.ref)) fail(file, `${where}: unknown title "${vis.ref}"`);
        if (vis.ref === 'tools' && page !== 'studio')
          fail(file, `${where}: the tools title exists only on the Studio page`);
        break;
      case 'placeholder':
        if (typeof vis.label !== 'string' || !vis.label)
          fail(file, `${where}: placeholder needs a label`);
        break;
      default:
        fail(file, `${where}: unknown visual kind "${(vis as { kind?: string }).kind}"`);
    }
  }
  if (Math.abs(expectStart - v.durationSec) > 1e-6)
    fail(file, `last scene ends at ${expectStart}, durationSec is ${v.durationSec}`);
  return v as VslScript;
}

export async function loadScript(pkgDir: string, page: PageId, lang: Lang): Promise<VslScript> {
  const file = join(pkgDir, 'src', 'vsl', `${page}.${lang}.json`);
  return validateScript(JSON.parse(await readFile(file, 'utf8')), file, page);
}

export interface VslContext {
  page: PageId;
  lang: Lang;
  t: Dict;
  shots: ShotIndex;
  /** The generated public dir (shots and clips already copied there). */
  publicDir: string;
  /** Label of the page's primary CTA, shown on the end card. */
  ctaLabel: string;
}

function clipFor(publicDir: string, ref: string): { src: string; video: boolean } | null {
  for (const ext of CLIP_VIDEO)
    if (existsSync(join(publicDir, 'vsl', 'clips', `${ref}.${ext}`)))
      return { src: `/vsl/clips/${ref}.${ext}`, video: true };
  for (const ext of CLIP_IMAGE)
    if (existsSync(join(publicDir, 'vsl', 'clips', `${ref}.${ext}`)))
      return { src: `/vsl/clips/${ref}.${ext}`, video: false };
  return null;
}

function placeholderBox(label: string, pending: string): string {
  return `<div class="vsl__placeholder"><span><b>${esc(pending)}</b><br>${esc(label)}</span></div>`;
}

function visualHtml(scene: Scene, ctx: VslContext): { html: string; clip: boolean } {
  const v = scene.visual;
  const pending = ctx.t.common.vsl.pending;
  switch (v.kind) {
    case 'shot':
      return {
        html: ctx.shots.has(v.ref)
          ? picture(v.ref, ctx.shots, {
              label: ctx.t.shots[v.ref as keyof Dict['shots']] ?? v.ref,
              pendingText: pending,
              className: 'vsl__media',
            })
          : placeholderBox(
              `${v.ref} · ${ctx.t.shots[v.ref as keyof Dict['shots']] ?? ''}`,
              pending,
            ),
        clip: false,
      };
    case 'screen': {
      const clip = clipFor(ctx.publicDir, v.ref);
      if (clip?.video)
        return {
          html: `<video class="vsl__media"${attrs({ src: clip.src, muted: true, playsinline: true, preload: 'none' })}></video>`,
          clip: true,
        };
      if (clip)
        return {
          html: `<img class="vsl__media"${attrs({ src: clip.src, alt: '', loading: 'lazy', decoding: 'async' })}>`,
          clip: false,
        };
      if (v.shot && ctx.shots.has(v.shot)) {
        return {
          html: picture(v.shot, ctx.shots, {
            label: v.label ?? v.shot,
            pendingText: pending,
            className: 'vsl__media',
          }),
          clip: false,
        };
      }
      return { html: placeholderBox(v.label ?? v.ref, pending), clip: false };
    }
    case 'title': {
      const mark = `<img class="vsl__wordmark" src="/brand/renoda-wordmark-light.svg" alt="Renoda" width="840" height="208">`;
      if (v.ref === 'tools') {
        const words = ctx.page === 'studio' ? ctx.t.studio.tools : [];
        return {
          html: `<div class="vsl__title vsl__title--tools"><ul>${words.map((w) => `<li>${esc(w)}</li>`).join('')}</ul></div>`,
          clip: false,
        };
      }
      if (v.ref === 'end') {
        return {
          html: `<div class="vsl__title vsl__title--end">${mark}<span class="vsl__cta">${esc(ctx.ctaLabel)}</span></div>`,
          clip: false,
        };
      }
      return { html: `<div class="vsl__title">${mark}</div>`, clip: false };
    }
    case 'placeholder':
      return { html: placeholderBox(v.label, pending), clip: false };
  }
}

const ICONS = {
  play: '<svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24"><polygon points="7 4 20 12 7 20" fill="currentColor"/></svg>',
  pause:
    '<svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24"><rect x="6" y="4" width="4" height="16" fill="currentColor"/><rect x="14" y="4" width="4" height="16" fill="currentColor"/></svg>',
  volume:
    '<svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2"><polygon points="4 9 8 9 13 5 13 19 8 15 4 15" fill="currentColor"/><path d="M16 9a4 4 0 0 1 0 6M18.5 6.5a8 8 0 0 1 0 11"/></svg>',
  fullscreen:
    '<svg aria-hidden="true" viewBox="0 0 24 24" width="24" height="24" fill="none" stroke="currentColor" stroke-width="2"><path d="M4 9V4h5M20 9V4h-5M4 15v5h5M20 15v5h-5"/></svg>',
};

/** Renders the VSL slot; writes nothing. The VTT text is returned for the caller to write. */
export function renderVsl(
  script: VslScript,
  ctx: VslContext,
): { html: string; vtt: string; vttPath: string } {
  const base = `vsl/${ctx.page}.${ctx.lang}`;
  const vttPath = `/${base}.vtt`;
  const timed = script.scenes.map((s) => ({
    start: s.start,
    end: s.end,
    move: (s.visual.move ?? 'none') as Move,
    caption: s.caption,
  }));
  const vtt = toVtt(timed);
  const v = ctx.t.common.vsl;
  const transcript =
    `<details class="vsl__transcript"><summary>${esc(v.transcript)}</summary><ol>` +
    script.scenes
      .filter((s) => s.vo.trim())
      .map((s) => `<li>${esc(s.vo)}</li>`)
      .join('') +
    `</ol></details>`;

  // The real video replaces the animatic: plain <video>, no JSON, no player import.
  if (existsSync(join(ctx.publicDir, `${base}.mp4`))) {
    const first = script.scenes[0]!.visual;
    const posterId =
      first.kind === 'shot' ? first.ref : first.kind === 'screen' ? first.shot : undefined;
    const poster = posterId && ctx.shots.get(posterId);
    const posterSrc = poster
      ? `/shots/${posterId}-${poster.widths[poster.widths.length - 1]}.jpg`
      : undefined;
    const html =
      `<div class="vsl vsl--video">` +
      `<video class="vsl__video"${attrs({ controls: true, preload: 'none', playsinline: true, poster: posterSrc, 'aria-label': v.label })}>` +
      `<source${attrs({ src: `/${base}.mp4`, type: 'video/mp4' })}>` +
      `<track${attrs({ kind: 'captions', src: vttPath, srclang: ctx.lang, label: ctx.lang === 'tr' ? 'Türkçe' : 'English', default: true })}>` +
      `</video></div>${transcript}`;
    return { html, vtt, vttPath };
  }

  const voiceover =
    script.voiceover && existsSync(join(ctx.publicDir, script.voiceover))
      ? `/${script.voiceover}`
      : null;
  const layers = script.scenes.map((s, i) => {
    const vis = visualHtml(s, ctx);
    return {
      html: `<div${attrs({ class: 'vsl__scene', 'data-scene': i, hidden: i !== 0 })}>${vis.html}</div>`,
      clip: vis.clip,
    };
  });
  const data: PlayerData = {
    duration: script.durationSec,
    voiceover,
    scenes: script.scenes.map((s, i) => ({ ...timed[i]!, clip: layers[i]!.clip })),
  };
  const total = `0:00 / ${Math.floor(script.durationSec / 60)}:${String(Math.floor(script.durationSec % 60)).padStart(2, '0')}`;
  const html =
    `<div class="vsl vsl--animatic"${attrs({ 'data-vsl': `${ctx.page}.${ctx.lang}`, tabindex: '-1' })}>` +
    `<div class="vsl__stage">${layers.map((l) => l.html).join('')}` +
    `<p class="vsl__badge">${esc(v.draft)}</p>` +
    `<p class="vsl__caption" aria-hidden="true">${esc(script.scenes[0]!.caption)}</p>` +
    `<button type="button" class="vsl__big js-only"${attrs({ 'aria-label': v.play })}>${ICONS.play}</button>` +
    `</div>` +
    `<div class="vsl__controls js-only">` +
    `<button type="button" class="vsl__btn" data-act="play"${attrs({ 'aria-label': v.play, 'data-label-play': v.play, 'data-label-pause': v.pause, 'data-label-replay': v.replay })}>${ICONS.play}${ICONS.pause}</button>` +
    `<input type="range" class="vsl__seek"${attrs({ min: 0, max: script.durationSec, step: 0.1, value: 0, 'aria-label': v.seek })}>` +
    `<span class="vsl__time">${esc(total)}</span>` +
    (voiceover
      ? `<button type="button" class="vsl__btn" data-act="mute"${attrs({ 'aria-label': v.mute, 'aria-pressed': 'false', 'data-label-mute': v.mute, 'data-label-unmute': v.unmute })}>${ICONS.volume}</button>`
      : '') +
    `<button type="button" class="vsl__btn" data-act="fullscreen"${attrs({ 'aria-label': v.fullscreen, 'data-label-enter': v.fullscreen, 'data-label-exit': v.exitFullscreen })}>${ICONS.fullscreen}</button>` +
    `</div>` +
    (voiceover
      ? `<audio class="vsl__audio"${attrs({ src: voiceover, preload: 'none' })}></audio>`
      : '') +
    `<script type="application/json" class="vsl__data">${jsonScript(data)}</script>` +
    `</div>${transcript}`;
  return { html, vtt, vttPath };
}
