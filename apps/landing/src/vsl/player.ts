// VSL animatic player (handoff §3.2, spec §3.3). The slot markup and scene data are rendered at build time (site/vsl.ts);
// this module only drives them: a requestAnimationFrame loop sets opacity/transform through CSSOM (allowed by the CSP),
// burned-in captions, play/pause, scrubber, mute (only with a voice-over), fullscreen, keyboard, reduced motion.
import { clock, opacities, progress, sceneAt, transformFor } from './timeline.ts';
import { type PlayerData } from './types.ts';

export interface PlayerOptions {
  /** `?vsl-export=1`: fill the viewport, hide controls, autoplay muted from 0, flag the end (export script only). */
  exportMode?: boolean;
  /** Injected for tests. */
  now?: () => number;
  raf?: (cb: () => void) => number;
  cancelRaf?: (id: number) => void;
}

export interface PlayerHandle {
  play(): void;
  pause(): void;
  seek(t: number): void;
  readonly time: number;
  readonly playing: boolean;
  readonly ended: boolean;
  /** Renders the current time once (tests). */
  tick(): void;
}

function q<T extends Element>(root: Element, sel: string): T | null {
  return root.querySelector<T>(sel);
}

export function mountPlayer(root: HTMLElement, opts: PlayerOptions = {}): PlayerHandle | null {
  const dataEl = q<HTMLScriptElement>(root, '.vsl__data');
  if (!dataEl?.textContent) return null;
  const data = JSON.parse(dataEl.textContent) as PlayerData;
  const now = opts.now ?? (() => performance.now());
  const raf = opts.raf ?? ((cb) => requestAnimationFrame(cb));
  const cancelRaf = opts.cancelRaf ?? ((id) => cancelAnimationFrame(id));

  const layers = [...root.querySelectorAll<HTMLElement>('.vsl__scene')];
  const caption = q<HTMLElement>(root, '.vsl__caption');
  const big = q<HTMLButtonElement>(root, '.vsl__big');
  const playBtn = q<HTMLButtonElement>(root, '[data-act="play"]');
  const muteBtn = q<HTMLButtonElement>(root, '[data-act="mute"]');
  const fsBtn = q<HTMLButtonElement>(root, '[data-act="fullscreen"]');
  const seek = q<HTMLInputElement>(root, '.vsl__seek');
  const timeEl = q<HTMLElement>(root, '.vsl__time');
  const audio = q<HTMLAudioElement>(root, '.vsl__audio');
  const media = layers.map((l) => l.firstElementChild as HTMLElement | null);
  const clips = layers.map((l, i) => (data.scenes[i]?.clip ? l.querySelector('video') : null));

  const motionQuery =
    typeof matchMedia === 'function' ? matchMedia('(prefers-reduced-motion: reduce)') : null;
  let reduced = motionQuery?.matches ?? false;
  motionQuery?.addEventListener?.('change', (e) => {
    reduced = e.matches;
    render();
  });

  let t = 0;
  let playing = false;
  let ended = false;
  let last = 0;
  let frame = 0;
  let lastCaption = -1;

  function render(): void {
    const ops = opacities(data.scenes, t, reduced);
    const current = sceneAt(data.scenes, t);
    layers.forEach((layer, i) => {
      const op = ops[i] ?? 0;
      layer.hidden = op <= 0;
      layer.style.opacity = String(op);
      const s = data.scenes[i];
      const m = media[i];
      if (s && m) m.style.transform = transformFor(s.move, progress(s, t), reduced);
      const clip = clips[i];
      if (clip && s) {
        const local = Math.max(0, t - s.start);
        const length = Number.isFinite(clip.duration) ? clip.duration : Infinity;
        // A clip shorter than its scene holds its last frame (play() on an ended clip would restart it every frame).
        if (playing && i === current && local < length) {
          if (Math.abs(clip.currentTime - local) > 0.3) clip.currentTime = Math.min(local, length);
          if (clip.paused && !clip.ended) void clip.play().catch(() => undefined);
        } else if (!clip.paused) clip.pause();
      }
    });
    if (caption && current !== lastCaption) {
      caption.textContent = data.scenes[current]?.caption ?? '';
      lastCaption = current;
    }
    const label = `${clock(t)} / ${clock(data.duration)}`;
    if (seek) {
      seek.value = String(Math.round(t * 10) / 10);
      seek.setAttribute('aria-valuetext', label);
      seek.style.setProperty('--progress', `${(t / data.duration) * 100}%`);
    }
    if (timeEl) timeEl.textContent = label;
  }

  function syncButtons(): void {
    root.classList.toggle('is-playing', playing);
    root.classList.toggle('is-ended', ended);
    if (playBtn) {
      const key = playing ? 'labelPause' : ended ? 'labelReplay' : 'labelPlay';
      playBtn.setAttribute('aria-label', playBtn.dataset[key] ?? '');
    }
  }

  function loop(): void {
    if (!playing) return;
    const n = now();
    t += (n - last) / 1000;
    last = n;
    // The voice-over is the master clock while it plays: drift beyond a quarter second snaps to it.
    if (audio && !audio.paused && !audio.ended && Math.abs(audio.currentTime - t) > 0.25)
      t = audio.currentTime;
    if (t >= data.duration) {
      t = data.duration;
      playing = false;
      ended = true;
      audio?.pause();
      render();
      syncButtons();
      if (opts.exportMode) document.documentElement.dataset.vslDone = '1';
      return;
    }
    render();
    frame = raf(loop);
  }

  function play(): void {
    if (playing) return;
    if (ended || t >= data.duration) {
      t = 0;
      ended = false;
    }
    playing = true;
    last = now();
    if (!root.classList.contains('has-started')) {
      root.classList.add('has-started');
      // Scene images sit in hidden layers, where lazy loading never starts: fetch them now that the viewer pressed play.
      for (const img of root.querySelectorAll('img[loading="lazy"]'))
        img.setAttribute('loading', 'eager');
      for (const v of root.querySelectorAll<HTMLVideoElement>('.vsl__scene video'))
        v.preload = 'auto';
    }
    if (audio) {
      audio.currentTime = t;
      void audio.play().catch(() => undefined);
    }
    syncButtons();
    frame = raf(loop);
  }

  function pause(): void {
    if (!playing) return;
    playing = false;
    cancelRaf(frame);
    audio?.pause();
    render();
    syncButtons();
  }

  function seekTo(value: number): void {
    t = Math.min(Math.max(0, value), data.duration);
    ended = false;
    last = now();
    if (audio) {
      audio.currentTime = t;
      // Scrubbing back after the voice-over finished (the end card has no line): start it again.
      const length = Number.isFinite(audio.duration) ? audio.duration : Infinity;
      if (playing && audio.paused && t < length) void audio.play().catch(() => undefined);
    }
    render();
    syncButtons();
  }

  big?.addEventListener('click', () => {
    play();
    playBtn?.focus();
  });
  playBtn?.addEventListener('click', () => (playing ? pause() : play()));
  seek?.addEventListener('input', () => seekTo(Number(seek.value)));
  if (muteBtn && audio) {
    muteBtn.addEventListener('click', () => {
      audio.muted = !audio.muted;
      muteBtn.setAttribute('aria-pressed', String(audio.muted));
      muteBtn.setAttribute(
        'aria-label',
        (audio.muted ? muteBtn.dataset.labelUnmute : muteBtn.dataset.labelMute) ?? '',
      );
    });
  }
  if (fsBtn) {
    if (!document.fullscreenEnabled || typeof root.requestFullscreen !== 'function')
      fsBtn.hidden = true;
    fsBtn.addEventListener('click', () => {
      if (document.fullscreenElement) void document.exitFullscreen();
      else void root.requestFullscreen().catch(() => undefined);
    });
    document.addEventListener('fullscreenchange', () => {
      const on = document.fullscreenElement === root;
      fsBtn.setAttribute(
        'aria-label',
        (on ? fsBtn.dataset.labelExit : fsBtn.dataset.labelEnter) ?? '',
      );
    });
  }
  // Space / K toggle playback when focus is on the player itself (after a click on the stage); keyboard users use the native
  // play button, scrubber and buttons, which keep their own keys.
  root.querySelector('.vsl__stage')?.addEventListener('click', (e) => {
    if ((e.target as HTMLElement).closest('button')) return;
    root.focus({ preventScroll: true });
    if (playing) pause();
    else play();
  });
  root.addEventListener('keydown', (e) => {
    const target = e.target as HTMLElement | null;
    if (target && target !== root && target.closest('button, input, a, summary')) return;
    if (e.key === ' ' || e.key === 'k' || e.key === 'K') {
      e.preventDefault();
      if (playing) pause();
      else play();
    }
  });
  document.addEventListener('visibilitychange', () => {
    if (document.visibilityState === 'hidden') pause();
  });

  root.classList.add('is-ready');
  render();
  syncButtons();

  if (opts.exportMode) {
    document.documentElement.classList.add('vsl-export');
    root.classList.add('vsl--export');
    // Playwright's recorder captures no audio: the export is muted, the voice-over is muxed afterwards with ffmpeg.
    if (audio) audio.muted = true;
    play();
  }

  return {
    play,
    pause,
    seek: seekTo,
    tick: () => {
      if (playing) {
        const n = now();
        t = Math.min(data.duration, t + (n - last) / 1000);
        last = n;
      }
      render();
    },
    get time() {
      return t;
    },
    get playing() {
      return playing;
    },
    get ended() {
      return ended;
    },
  };
}
