import { useEffect, useLayoutEffect, useRef, useState } from 'react';

/** Web Speech is not in lib.dom consistently. Keep the adapter limited to the standard API we actually use. */
export interface RecognitionResult {
  isFinal: boolean;
  length: number;
  [index: number]: { transcript: string };
}
export interface RecognitionEvent { resultIndex: number; results: ArrayLike<RecognitionResult> }
export interface Recognition {
  lang: string;
  continuous: boolean;
  interimResults: boolean;
  maxAlternatives: number;
  onstart: (() => void) | null;
  onend: (() => void) | null;
  onresult: ((event: RecognitionEvent) => void) | null;
  onerror: ((event: { error: string }) => void) | null;
  start(): void;
  stop(): void;
  abort(): void;
}
type RecognitionConstructor = new () => Recognition;
type SpeechWindow = Window & { SpeechRecognition?: RecognitionConstructor; webkitSpeechRecognition?: RecognitionConstructor };
export type DictationError = 'permission' | 'microphone' | 'network' | 'noSpeech' | 'language' | 'failed' | 'unsupported';
export type DictationState = 'idle' | 'starting' | 'listening' | 'stopping';
export const DICTATION_MAX_MS = 60_000;

function constructorOf(): RecognitionConstructor | undefined {
  if (typeof window === 'undefined') return;
  const browser = window as SpeechWindow;
  return browser.SpeechRecognition ?? browser.webkitSpeechRecognition;
}
function errorName(failure: unknown): string {
  return typeof failure === 'object' && failure !== null && 'name' in failure && typeof failure.name === 'string' ? failure.name : 'failed';
}
function errorOf(code: string): DictationError {
  if (['not-allowed', 'service-not-allowed', 'NotAllowedError', 'SecurityError'].includes(code)) return 'permission';
  if (code === 'audio-capture' || code === 'NotFoundError') return 'microphone';
  if (code === 'no-speech') return 'noSpeech';
  if (code === 'network') return 'network';
  if (code === 'language-not-supported') return 'language';
  return 'failed';
}

/** Owns a single foreground speech session. No audio buffers, persistence, fetches or automatic restarts. */
export function useDictation({ enabled, language, onText }: { enabled: boolean; language: string; onText: (text: string) => void }) {
  const [state, setState] = useState<DictationState>('idle');
  const [interim, setInterim] = useState('');
  const [error, setError] = useState<DictationError | null>(null);
  const current = useRef<Recognition | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const stoppingTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const latest = useRef({ enabled, onText });
  useLayoutEffect(() => { latest.current = { enabled, onText }; }, [enabled, onText]);

  function clearTimers() {
    if (timer.current !== null) clearTimeout(timer.current);
    if (stoppingTimer.current !== null) clearTimeout(stoppingTimer.current);
    timer.current = stoppingTimer.current = null;
  }
  function detach(recognition: Recognition) {
    recognition.onstart = recognition.onend = recognition.onresult = recognition.onerror = null;
  }
  function release() {
    const recognition = current.current;
    current.current = null;
    clearTimers();
    if (recognition) { detach(recognition); try { recognition.abort(); } catch { /* already ended */ } }
  }
  function cancel() {
    release();
    setState('idle');
    setInterim('');
    setError(null);
  }
  function stop() {
    const recognition = current.current;
    if (!recognition || stoppingTimer.current !== null) return;
    setState('stopping');
    if (timer.current !== null) clearTimeout(timer.current);
    timer.current = null;
    try { recognition.stop(); } catch { cancel(); return; }
    // Some engines omit end after stop. Always release ownership after a short final-result grace period.
    if (current.current !== recognition) return;
    stoppingTimer.current = setTimeout(() => { if (current.current === recognition) cancel(); }, 2000);
  }
  function start() {
    if (!latest.current.enabled || current.current) return;
    const Constructor = constructorOf();
    setError(null);
    if (!Constructor) { setError('unsupported'); return; }
    let recognition: Recognition;
    try { recognition = new Constructor(); } catch (failure) { setError(errorOf(errorName(failure))); return; }
    recognition.lang = language;
    recognition.continuous = true;
    recognition.interimResults = true;
    recognition.maxAlternatives = 1;
    const finalized = new Set<number>();
    let heard = false;
    current.current = recognition;
    const live = () => current.current === recognition && latest.current.enabled;
    recognition.onstart = () => { if (live()) setState('listening'); };
    recognition.onresult = (event) => {
      if (!live()) return;
      const text: string[] = [], provisional: string[] = [];
      // Results are cumulative and interim results may be replaced. Commit final indices only once per session.
      for (let i = 0; i < event.results.length; i++) {
        const result = event.results[i];
        const transcript = result?.[0]?.transcript.trim();
        if (!transcript || !result) continue;
        if (result.isFinal && !finalized.has(i)) { finalized.add(i); text.push(transcript); }
        else if (!result.isFinal) provisional.push(transcript);
      }
      if (text.length) { heard = true; latest.current.onText(text.join(' ')); }
      setInterim(provisional.join(' ').slice(0, 4000));
    };
    recognition.onend = () => {
      if (current.current !== recognition) return;
      current.current = null;
      detach(recognition);
      clearTimers();
      setState('idle'); setInterim('');
      if (!heard) setError((old) => old ?? 'noSpeech');
    };
    recognition.onerror = ({ error: code }) => {
      if (current.current !== recognition) return;
      release();
      setState('idle'); setInterim('');
      if (code !== 'aborted') setError(errorOf(code));
    };
    setState('starting');
    try {
      recognition.start();
      if (current.current !== recognition) return;
      timer.current = setTimeout(() => { if (current.current === recognition) stop(); }, DICTATION_MAX_MS);
    } catch (failure) {
      release(); setState('idle');
      setError(errorOf(errorName(failure)));
    }
  }

  useEffect(() => {
    // Disabling the composer must release the browser microphone and clear its status together.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    if (!enabled) cancel();
    // The enabled flag is the lifecycle boundary; callbacks use the latest draft and permissions via refs.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [enabled]);
  useEffect(() => {
    const hide = () => { if (document.hidden) cancel(); };
    const leave = () => cancel();
    document.addEventListener('visibilitychange', hide);
    window.addEventListener('pagehide', leave);
    return () => { document.removeEventListener('visibilitychange', hide); window.removeEventListener('pagehide', leave); release(); };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);
  return { supported: !!constructorOf(), state, interim, error, start, stop, cancel };
}
