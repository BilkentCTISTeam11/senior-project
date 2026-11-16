import { useThree } from '@react-three/fiber';
import { useEffect } from 'react';
import { disposeEditorEnvironment, rebuildEditorEnvironment } from './editorEnvironment';

/**
 * Mounted once inside the editor `<Canvas>`: rebuilds the metals' environment after a WebGL context restore and disposes it when the
 * Canvas unmounts. The environment itself is made lazily by the first metal (`editorEnvironment`), never here.
 */
export function EnvironmentLifecycle() {
  const gl = useThree((s) => s.gl);
  const scene = useThree((s) => s.scene);
  useEffect(() => {
    const canvas = gl.domElement;
    const onRestored = () => rebuildEditorEnvironment(gl, scene);
    canvas.addEventListener('webglcontextrestored', onRestored);
    return () => {
      canvas.removeEventListener('webglcontextrestored', onRestored);
      // StrictMode runs this cleanup and then the effect again on the same renderer: dispose only if it did not come back, so the
      // materials already holding the texture keep a live one.
      queueMicrotask(() => {
        if (!canvas.isConnected) disposeEditorEnvironment(gl);
      });
    };
  }, [gl, scene]);
  return null;
}
