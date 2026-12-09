// VSL animatic data (handoff §3.1). Source files: src/vsl/<page>.<lang>.json, validated at build time by site/vsl.ts.

export const MOVES = ['none', 'push-in', 'pull-out', 'pan-left', 'pan-right'] as const;
export type Move = (typeof MOVES)[number];

export const TITLE_REFS = ['wordmark', 'tools', 'end'] as const;
export type TitleRef = (typeof TITLE_REFS)[number];

export type Visual =
  /** An image slot from the shot list (H1…V5). */
  | { kind: 'shot'; ref: string; move?: Move; label?: string }
  /** A screen recording or screenshot in public/vsl/clips/<ref>.(mp4|webm|jpg|png|webp); falls back to `shot`, then a placeholder. */
  | { kind: 'screen'; ref: string; shot?: string; move?: Move; label?: string }
  /** Logo, the Studio tools strip, or the end card with the CTA text. */
  | { kind: 'title'; ref: TitleRef; move?: Move }
  /** A labelled box for footage that does not exist yet (lifestyle shots). */
  | { kind: 'placeholder'; label: string; move?: Move };

export interface Scene {
  id: string;
  start: number;
  end: number;
  visual: Visual;
  /** Burned-in caption and the WebVTT cue. */
  caption: string;
  /** Voice-over line for the recording session (shown in the transcript). */
  vo: string;
}

export interface VslScript {
  id: 'homeowner' | 'studio' | 'vendor';
  durationSec: number;
  /** Path under public/ of the voice-over export; used only when the file exists. */
  voiceover?: string;
  scenes: Scene[];
}

/** What the browser player gets, inlined as JSON in the page. */
export interface PlayerData {
  duration: number;
  /** Absolute path of the voice-over file, or null when none was delivered. */
  voiceover: string | null;
  scenes: { start: number; end: number; move: Move; caption: string; clip: boolean }[];
}
