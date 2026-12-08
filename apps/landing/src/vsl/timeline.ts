// Pure timeline maths for the VSL animatic: which scene is on screen, crossfade opacity, Ken Burns transform, WebVTT.
// No DOM access, so the build (VTT) and the unit tests use it directly.
import { type Move } from './types.ts';

export interface TimedScene {
  start: number;
  end: number;
  move: Move;
  caption: string;
}

/** Crossfade length in seconds at each scene boundary (half before, half after the cut). */
export const FADE = 0.5;
/** Ken Burns zoom for moving shots. */
export const ZOOM = 1.08;
/** Horizontal travel of a pan, as a percentage of the frame width. */
export const PAN = 3.5;

export function clamp(value: number, min: number, max: number): number {
  return Math.min(max, Math.max(min, value));
}

/** Index of the scene that owns time `t` (the last one for t ≥ duration, the first for t < 0). */
export function sceneAt(scenes: readonly TimedScene[], t: number): number {
  if (scenes.length === 0) return -1;
  for (let i = 0; i < scenes.length; i += 1) {
    if (t < scenes[i]!.end) return i;
  }
  return scenes.length - 1;
}

/**
 * Opacity of every scene at time `t`. With `cuts` (reduced motion) only the owning scene is visible. Otherwise scene i
 * fades in over [start - FADE/2, start + FADE/2] on top of scene i-1; the first scene starts fully visible and the last one
 * stays visible at the end. The topmost visible layer always reaches 1, so there is never a see-through frame.
 */
export function opacities(scenes: readonly TimedScene[], t: number, cuts: boolean): number[] {
  const current = sceneAt(scenes, t);
  return scenes.map((s, i) => {
    if (cuts) return i === current ? 1 : 0;
    const fadeIn = i === 0 ? 1 : clamp((t - (s.start - FADE / 2)) / FADE, 0, 1);
    const next = scenes[i + 1];
    // A scene stays opaque underneath the next one until that one is fully in, then disappears.
    const covered = next ? t >= next.start + FADE / 2 : false;
    return covered ? 0 : fadeIn;
  });
}

/** CSS transform for a scene's move at progress p ∈ [0, 1] through the scene; identity with `still`. */
export function transformFor(move: Move, p: number, still: boolean): string {
  if (still || move === 'none') return 'none';
  const q = clamp(p, 0, 1);
  // Ease in-out so moves start and end softly.
  const e = q < 0.5 ? 2 * q * q : 1 - (-2 * q + 2) ** 2 / 2;
  const fmt = (n: number) => Number(n.toFixed(4));
  switch (move) {
    case 'push-in':
      return `scale(${fmt(1 + (ZOOM - 1) * e)})`;
    case 'pull-out':
      return `scale(${fmt(ZOOM - (ZOOM - 1) * e)})`;
    case 'pan-left':
      return `scale(${ZOOM}) translateX(${fmt(PAN / 2 - PAN * e)}%)`;
    case 'pan-right':
      return `scale(${ZOOM}) translateX(${fmt(-PAN / 2 + PAN * e)}%)`;
  }
}

/** Progress of `t` through scene `s`, 0…1. */
export function progress(s: TimedScene, t: number): number {
  const len = s.end - s.start;
  return len > 0 ? clamp((t - s.start) / len, 0, 1) : 1;
}

/** `m:ss` for the time display. */
export function clock(seconds: number): string {
  const s = Math.max(0, Math.floor(seconds));
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`;
}

function vttTime(seconds: number): string {
  const ms = Math.round(seconds * 1000);
  const h = Math.floor(ms / 3_600_000);
  const m = Math.floor((ms % 3_600_000) / 60_000);
  const s = Math.floor((ms % 60_000) / 1000);
  const rest = ms % 1000;
  return `${String(h).padStart(2, '0')}:${String(m).padStart(2, '0')}:${String(s).padStart(2, '0')}.${String(rest).padStart(3, '0')}`;
}

/** WebVTT captions; consecutive scenes with the same caption become one cue. */
export function toVtt(scenes: readonly TimedScene[]): string {
  const cues: { start: number; end: number; text: string }[] = [];
  for (const s of scenes) {
    const text = s.caption.trim();
    if (!text) continue;
    const last = cues[cues.length - 1];
    if (last && last.text === text && Math.abs(last.end - s.start) < 1e-6) last.end = s.end;
    else cues.push({ start: s.start, end: s.end, text });
  }
  // `-->` cannot appear in cue text; captions are plain sentences, so a stray one is replaced.
  const body = cues.map(
    (c, i) => `${i + 1}\n${vttTime(c.start)} --> ${vttTime(c.end)}\n${c.text.replace(/-->/g, '→')}`,
  );
  return `WEBVTT\n\n${body.join('\n\n')}\n`;
}
