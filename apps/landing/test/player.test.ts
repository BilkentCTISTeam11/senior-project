// @vitest-environment jsdom
import { afterAll, beforeAll, beforeEach, describe, expect, it } from 'vitest';
import { mountPlayer, type PlayerHandle } from '../src/vsl/player.ts';
import { type Rendered, renderWith } from './helpers.ts';

let rendered: Rendered;
let pageHtml: string;
beforeAll(async () => {
  rendered = await renderWith({});
  pageHtml = rendered.files.get('index.html')!;
});
afterAll(async () => rendered.cleanup());

let clockMs = 0;
let root: HTMLElement;
let player: PlayerHandle;
let frame: (() => void) | null = null;

beforeEach(() => {
  document.documentElement.innerHTML = new DOMParser().parseFromString(
    pageHtml,
    'text/html',
  ).documentElement.innerHTML;
  root = document.querySelector<HTMLElement>('.vsl--animatic')!;
  clockMs = 0;
  frame = null;
  player = mountPlayer(root, {
    now: () => clockMs,
    raf: (cb) => {
      frame = cb;
      return 1;
    },
    cancelRaf: () => {
      frame = null;
    },
  })!;
});

/** Advances the fake clock and runs the pending animation frame, like the browser would. */
const advance = (seconds: number) => {
  clockMs += seconds * 1000;
  const f = frame;
  frame = null;
  f?.();
};
const playBtn = () => root.querySelector<HTMLButtonElement>('[data-act="play"]')!;
const seek = () => root.querySelector<HTMLInputElement>('.vsl__seek')!;

describe('VSL player', () => {
  it('starts paused on the first scene', () => {
    expect(player.playing).toBe(false);
    expect(root.querySelectorAll('.vsl__scene:not([hidden])')).toHaveLength(1);
    expect(playBtn().getAttribute('aria-label')).toBe('Videoyu oynat');
  });

  it('plays from the big button, advances, and pauses from the play button', () => {
    root.querySelector<HTMLButtonElement>('.vsl__big')!.click();
    expect(player.playing).toBe(true);
    expect(root.classList.contains('has-started')).toBe(true);
    expect(playBtn().getAttribute('aria-label')).toBe('Duraklat');
    advance(7);
    expect(player.time).toBeCloseTo(7);
    expect(root.querySelector('.vsl__caption')!.textContent).toContain('Mağaza mağaza');
    playBtn().click();
    expect(player.playing).toBe(false);
    advance(3);
    expect(player.time).toBeCloseTo(7);
  });

  it('seeks from the scrubber and exposes the time as aria-valuetext', () => {
    seek().value = '30';
    seek().dispatchEvent(new Event('input'));
    expect(player.time).toBe(30);
    expect(seek().getAttribute('aria-valuetext')).toBe('0:30 / 1:02');
    expect(root.querySelector('.vsl__time')!.textContent).toBe('0:30 / 1:02');
  });

  it('ends on the last frame with a replay label, and replays from 0', () => {
    player.seek(61);
    player.play();
    advance(2);
    expect(player.ended).toBe(true);
    expect(player.playing).toBe(false);
    expect(player.time).toBe(62);
    expect(playBtn().getAttribute('aria-label')).toBe('Yeniden oynat');
    expect(root.querySelector('.vsl__scene:not([hidden]) .vsl__cta')!.textContent).toBe(
      'Erken erişime katıl',
    );
    playBtn().click();
    expect(player.playing).toBe(true);
    expect(player.time).toBe(0);
  });

  it('toggles with Space/K on the player itself but not when a control has focus', () => {
    root.dispatchEvent(new KeyboardEvent('keydown', { key: 'k', bubbles: true }));
    expect(player.playing).toBe(true);
    root.dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(player.playing).toBe(false);
    playBtn().dispatchEvent(new KeyboardEvent('keydown', { key: ' ', bubbles: true }));
    expect(player.playing).toBe(false);
  });

  it('has no mute button without a voice-over and hides fullscreen when unsupported', () => {
    expect(root.querySelector('[data-act="mute"]')).toBeNull();
    expect(root.querySelector<HTMLButtonElement>('[data-act="fullscreen"]')!.hidden).toBe(true);
  });

  it('flags the end in export mode (the export script waits for it)', () => {
    delete document.documentElement.dataset.vslDone;
    const p2 = mountPlayer(root, {
      exportMode: true,
      now: () => clockMs,
      raf: (cb) => ((frame = cb), 1),
      cancelRaf: () => undefined,
    })!;
    expect(p2.playing).toBe(true);
    expect(document.documentElement.classList.contains('vsl-export')).toBe(true);
    clockMs += 63_000;
    frame?.();
    expect(document.documentElement.dataset.vslDone).toBe('1');
  });

  it('pauses when the tab is hidden', () => {
    player.play();
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    expect(player.playing).toBe(false);
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
  });

  it('switches scene images to eager loading on the first play', () => {
    const img = document.createElement('img');
    img.setAttribute('loading', 'lazy');
    root.querySelector('.vsl__scene')!.append(img);
    player.play();
    expect(img.getAttribute('loading')).toBe('eager');
  });
});

describe('VSL player with media', () => {
  // jsdom has no media playback: a minimal fake for <audio>/<video> state.
  function fakeMedia(el: HTMLMediaElement, duration: number) {
    const state = { paused: true, ended: false, currentTime: 0, plays: 0 };
    Object.defineProperties(el, {
      paused: { get: () => state.paused },
      ended: { get: () => state.ended },
      duration: { get: () => duration },
      currentTime: { get: () => state.currentTime, set: (v: number) => (state.currentTime = v) },
      play: {
        value: () => (
          (state.paused = false),
          (state.ended = false),
          (state.plays += 1),
          Promise.resolve()
        ),
      },
      pause: { value: () => (state.paused = true) },
    });
    return state;
  }

  function mountWith(extra: (root: HTMLElement) => void) {
    const data = JSON.parse(root.querySelector('.vsl__data')!.textContent!);
    extra(root);
    root.querySelector('.vsl__data')!.textContent = JSON.stringify(data);
    return mountPlayer(root, {
      now: () => clockMs,
      raf: (cb) => ((frame = cb), 1),
      cancelRaf: () => (frame = null),
    })!;
  }

  it('restarts a finished voice-over when the viewer scrubs back while playing', () => {
    const audio = document.createElement('audio');
    audio.className = 'vsl__audio';
    const st = fakeMedia(audio, 55);
    const p = mountWith((r) => r.append(audio));
    p.play();
    expect(st.plays).toBe(1);
    // The voice-over ran out at 55 s (end card without a line) and paused itself.
    st.paused = true;
    st.ended = true;
    p.seek(10);
    expect(st.currentTime).toBe(10);
    expect(st.paused).toBe(false);
    expect(st.plays).toBe(2);
  });

  it('snaps the clock to the voice-over when they drift apart', () => {
    const audio = document.createElement('audio');
    audio.className = 'vsl__audio';
    const st = fakeMedia(audio, 62);
    const p = mountWith((r) => r.append(audio));
    p.play();
    st.currentTime = 5;
    clockMs += 1000; // the timer says 1 s, the audio says 5 s
    frame?.();
    expect(p.time).toBe(5);
  });

  it('holds a clip shorter than its scene on its last frame instead of looping it', () => {
    const data = JSON.parse(root.querySelector('.vsl__data')!.textContent!);
    data.scenes[0].clip = true;
    root.querySelector('.vsl__data')!.textContent = JSON.stringify(data);
    const video = document.createElement('video');
    const layer = root.querySelector('.vsl__scene')!;
    layer.replaceChildren(video);
    const st = fakeMedia(video, 2);
    const p = mountPlayer(root, {
      now: () => clockMs,
      raf: (cb) => ((frame = cb), 1),
      cancelRaf: () => (frame = null),
    })!;
    p.play();
    clockMs += 1000;
    frame?.();
    expect(st.paused).toBe(false);
    st.paused = true;
    st.ended = true;
    const playsBefore = st.plays;
    for (let i = 0; i < 5; i += 1) {
      clockMs += 500;
      frame?.();
    }
    expect(st.plays).toBe(playsBefore);
  });

  it('uses hard cuts and no transforms under reduced motion', () => {
    const original = window.matchMedia;
    window.matchMedia = ((q: string) => ({
      matches: q.includes('reduce'),
      addEventListener: () => undefined,
    })) as unknown as typeof window.matchMedia;
    try {
      const p = mountPlayer(root, {
        now: () => clockMs,
        raf: (cb) => ((frame = cb), 1),
        cancelRaf: () => undefined,
      })!;
      p.seek(6);
      const visible = [...root.querySelectorAll<HTMLElement>('.vsl__scene:not([hidden])')];
      expect(visible).toHaveLength(1);
      expect((visible[0]!.firstElementChild as HTMLElement).style.transform).toBe('none');
    } finally {
      window.matchMedia = original;
    }
  });
});
