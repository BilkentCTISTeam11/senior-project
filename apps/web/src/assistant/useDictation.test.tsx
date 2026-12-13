// @vitest-environment jsdom
import { act, useLayoutEffect } from 'react';
import { createRoot, type Root } from 'react-dom/client';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { DICTATION_MAX_MS, useDictation, type Recognition } from './useDictation';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;
class FakeRecognition implements Recognition {
  static instances: FakeRecognition[] = [];
  lang = ''; continuous = false; interimResults = false; maxAlternatives = 0;
  onstart: Recognition['onstart'] = null;
  onend: Recognition['onend'] = null;
  onresult: Recognition['onresult'] = null;
  onerror: Recognition['onerror'] = null;
  start = vi.fn(); stop = vi.fn(); abort = vi.fn();
  constructor() { FakeRecognition.instances.push(this); }
  result(rows: [string, boolean][]) {
    this.onresult?.({ resultIndex: 0, results: rows.map(([transcript, isFinal]) => ({ isFinal, length: 1, 0: { transcript } })) });
  }
}
let root: Root, box: HTMLDivElement;
let controller: ReturnType<typeof useDictation>;
let onText: ReturnType<typeof vi.fn<(text: string) => void>>;
function Harness({ enabled = true, language = 'tr-TR' }: { enabled?: boolean; language?: string }) {
  const value = useDictation({ enabled, language, onText });
  useLayoutEffect(() => { controller = value; }, [value]);
  return <span>{value.state}:{value.interim}:{value.error}</span>;
}
async function render(props = {}) { await act(async () => root.render(<Harness {...props} />)); }
const engine = () => FakeRecognition.instances.at(-1)!;
beforeEach(() => {
  FakeRecognition.instances = [];
  onText = vi.fn();
  box = document.createElement('div'); document.body.append(box); root = createRoot(box);
  vi.stubGlobal('SpeechRecognition', FakeRecognition);
});
afterEach(async () => { await act(async () => root.unmount()); box.remove(); vi.unstubAllGlobals(); vi.useRealTimers(); });

describe('foreground dictation lifecycle', () => {
  it('waits for an explicit start, keeps interim separate and commits cumulative final results only once', async () => {
    await render(); expect(FakeRecognition.instances).toHaveLength(0);
    act(() => controller.start());
    expect(engine().lang).toBe('tr-TR'); expect(engine().continuous).toBe(true); expect(engine().interimResults).toBe(true);
    act(() => engine().onstart?.()); expect(controller.state).toBe('listening');
    act(() => engine().result([['Bir salon', false]]));
    expect(controller.interim).toBe('Bir salon'); expect(onText).not.toHaveBeenCalled();
    act(() => engine().result([['Bir salon', true], ['istiyorum', false]]));
    act(() => engine().result([['Bir salon', true], ['istiyorum', false]]));
    expect(onText.mock.calls).toEqual([['Bir salon']]);
    act(() => engine().result([['Bir salon', true], ['istiyorum', true]]));
    expect(onText.mock.calls).toEqual([['Bir salon'], ['istiyorum']]);
    expect(controller.interim).toBe('');
  });
  it('supports the Safari-prefixed constructor and the selected English locale', async () => {
    vi.stubGlobal('SpeechRecognition', undefined); vi.stubGlobal('webkitSpeechRecognition', FakeRecognition);
    await render({ language: 'en-US' }); act(() => controller.start());
    expect(controller.supported).toBe(true); expect(engine().lang).toBe('en-US');
  });
  it('does not construct a second recognition while one is starting; accepts final text after stop', async () => {
    await render(); act(() => { controller.start(); controller.start(); });
    expect(FakeRecognition.instances).toHaveLength(1);
    act(() => controller.stop()); expect(engine().stop).toHaveBeenCalledOnce(); expect(controller.state).toBe('stopping');
    act(() => engine().result([['Final words', true]])); expect(onText).toHaveBeenCalledWith('Final words');
    act(() => engine().onend?.()); expect(controller.state).toBe('idle');
  });
  it.each([
    ['not-allowed', 'permission'], ['service-not-allowed', 'permission'], ['audio-capture', 'microphone'],
    ['network', 'network'], ['no-speech', 'noSpeech'], ['language-not-supported', 'language'],
  ])('maps %s to %s and releases the microphone', async (error, expected) => {
    await render(); act(() => controller.start()); const old = engine();
    act(() => old.onerror?.({ error })); expect(controller.error).toBe(expected); expect(controller.state).toBe('idle');
    expect(old.abort).toHaveBeenCalledOnce(); expect(old.onresult).toBeNull();
  });
  it('reports unsupported browsers without attempting any audio or network call', async () => {
    vi.stubGlobal('SpeechRecognition', undefined); vi.stubGlobal('webkitSpeechRecognition', undefined);
    await render(); act(() => controller.start()); expect(controller.error).toBe('unsupported');
    expect(FakeRecognition.instances).toHaveLength(0);
  });
  it('aborts on disable and ignores stale results after a new session starts', async () => {
    await render(); act(() => controller.start()); const old = engine(), late = old.onresult!;
    await render({ enabled: false }); expect(old.abort).toHaveBeenCalledOnce(); expect(controller.state).toBe('idle');
    await render(); act(() => controller.start());
    act(() => late({ resultIndex: 0, results: [{ isFinal: true, length: 1, 0: { transcript: 'Old private words' } }] }));
    expect(onText).not.toHaveBeenCalled();
    act(() => engine().result([['New session', true]])); expect(onText).toHaveBeenCalledWith('New session');
  });
  it('aborts when the page is hidden or exited and on unmount', async () => {
    await render(); act(() => controller.start()); const first = engine();
    const hidden = vi.spyOn(document, 'hidden', 'get').mockReturnValue(true);
    act(() => document.dispatchEvent(new Event('visibilitychange'))); expect(first.abort).toHaveBeenCalledOnce(); hidden.mockRestore();
    act(() => controller.start()); const second = engine();
    act(() => window.dispatchEvent(new Event('pagehide'))); expect(second.abort).toHaveBeenCalledOnce();
    act(() => controller.start()); const third = engine();
    await act(async () => root.unmount()); expect(third.abort).toHaveBeenCalledOnce();
    root = createRoot(box);
  });
  it('bounds each session to 60 seconds and releases an engine that never sends end', async () => {
    vi.useFakeTimers(); await render(); act(() => controller.start());
    act(() => vi.advanceTimersByTime(DICTATION_MAX_MS)); expect(engine().stop).toHaveBeenCalledOnce();
    act(() => vi.advanceTimersByTime(2000)); expect(engine().abort).toHaveBeenCalledOnce(); expect(controller.state).toBe('idle');
    expect(vi.getTimerCount()).toBe(0);
  });
  it('handles start exceptions without leaving a microphone owner or timeout', async () => {
    class Denied extends FakeRecognition { override start = vi.fn(() => { throw new DOMException('Denied', 'NotAllowedError'); }); }
    vi.stubGlobal('SpeechRecognition', Denied); await render(); act(() => controller.start());
    expect(controller.error).toBe('permission'); expect(controller.state).toBe('idle'); expect(engine().abort).toHaveBeenCalledOnce();
  });
});
