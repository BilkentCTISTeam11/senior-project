import { Component, type ReactNode } from 'react';

/** An unavailable GLB leaves an interactive box in the editor. */
export class ModelErrorBoundary extends Component<
  { fallback: ReactNode; children: ReactNode },
  { failed: boolean }
> {
  override state = { failed: false };
  static getDerivedStateFromError() {
    return { failed: true };
  }
  override componentDidCatch(error: unknown) {
    console.warn('3D asset failed to load; showing proxy', error);
  }
  override render() {
    return this.state.failed ? this.props.fallback : this.props.children;
  }
}
