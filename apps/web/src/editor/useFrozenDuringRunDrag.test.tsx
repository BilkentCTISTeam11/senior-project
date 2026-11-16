// @vitest-environment jsdom
import { act } from 'react';
import { createRoot } from 'react-dom/client';
import { afterEach, expect, it } from 'vitest';
import { useEditorStore } from './editor.store';
import { useFrozenDuringRunDrag } from './useFrozenDuringRunDrag';

(globalThis as { IS_REACT_ACT_ENVIRONMENT?: boolean }).IS_REACT_ACT_ENVIRONMENT = true;

/** CV3-05a §8 fallback 3: a frozen subscription does not render per drag write, and releases on the drop. */
afterEach(() => useEditorStore.setState({ runDrag: null, lastChangeAt: 0 }));

it('holds its value and renders nothing while a run drag runs; the drop releases the current value', () => {
  let renders = 0;
  let seen = -1;
  function Probe() {
    renders++;
    seen = useFrozenDuringRunDrag((s) => s.lastChangeAt) ?? -1;
    return null;
  }
  useEditorStore.setState({ lastChangeAt: 0, runDrag: null });
  const host = document.createElement('div');
  const root = createRoot(host);
  act(() => root.render(<Probe />));
  expect(seen).toBe(0);
  act(() => useEditorStore.setState({ lastChangeAt: 1 }));
  expect(seen).toBe(1);
  const before = renders;
  act(() => useEditorStore.setState({ runDrag: {} as never }));
  act(() => useEditorStore.setState({ lastChangeAt: 2 }));
  act(() => useEditorStore.setState({ lastChangeAt: 3 }));
  expect(seen).toBe(1);
  expect(renders).toBe(before);
  act(() => useEditorStore.setState({ runDrag: null }));
  expect(seen).toBe(3);
  act(() => root.unmount());
});

it('a cancel (runDrag cleared without a drop) releases the freeze too', () => {
  let seen = -1;
  function Probe() {
    seen = useFrozenDuringRunDrag((s) => s.lastChangeAt) ?? -1;
    return null;
  }
  useEditorStore.setState({ lastChangeAt: 0, runDrag: null });
  const root = createRoot(document.createElement('div'));
  act(() => root.render(<Probe />));
  act(() => useEditorStore.setState({ runDrag: {} as never }));
  act(() => useEditorStore.setState({ lastChangeAt: 5 }));
  expect(seen).toBe(0);
  act(() => useEditorStore.getState().cancelRunDrag());
  expect(seen).toBe(5);
  act(() => root.unmount());
});

it('a free item drag (dragging, no runDrag) is not frozen', () => {
  let seen = -1;
  function Probe() {
    seen = useFrozenDuringRunDrag((s) => s.lastChangeAt) ?? -1;
    return null;
  }
  useEditorStore.setState({ lastChangeAt: 0, runDrag: null, dragging: false });
  const root = createRoot(document.createElement('div'));
  act(() => root.render(<Probe />));
  act(() => useEditorStore.setState({ dragging: true, lastChangeAt: 4 }));
  expect(seen).toBe(4);
  act(() => useEditorStore.setState({ dragging: false }));
  act(() => root.unmount());
});
