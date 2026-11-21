import { Component, type ReactNode } from 'react';
import { useEditorStore } from './editor.store';

/** CV3-05a5b web review m6 (and the module picker, 05a5c): a picker chunk that fails to load (offline, a stale deploy) closes the picker, not the editor. */
export class PickerBoundary extends Component<{ children: ReactNode }, { failed: boolean }> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch() {
    useEditorStore.getState().openKitchenPicker(null);
    useEditorStore.getState().openKitchenModulePicker(false);
  }
  override render() {
    return this.state.failed ? null : this.props.children;
  }
}
