import { useGLTF } from '@react-three/drei';
import { useEffect, useMemo, useRef, useState } from 'react';
import { type Material, type Mesh, type Object3D, type Texture } from 'three';

const isTexture = (v: unknown): v is Texture => typeof v === 'object' && v !== null && (v as Texture).isTexture === true;

/** Dispose a clone's geometry, its materials and every texture slot of them (`map`, `normalMap`, `roughnessMap`, …). */
export function disposeTree(root: Object3D) {
  root.traverse((o) => {
    const mesh = o as Mesh;
    if (!mesh.isMesh) return;
    mesh.geometry.dispose();
    for (const material of Array.isArray(mesh.material) ? mesh.material : [mesh.material]) {
      for (const value of Object.values(material as Material)) if (isTexture(value)) value.dispose();
      material.dispose();
    }
  });
}

/**
 * The clones of a canvas, per GLB URL. `release` clears the URL from the `useGLTF` cache and disposes its clones; a URL that
 * is still in the scene (a finish change keeps some products) is never released.
 */
export function createModelRegistry(clear: (url: string) => void = (url) => useGLTF.clear(url)) {
  const byUrl = new Map<string, Set<Object3D>>();
  return {
    register(url: string, clone: Object3D) {
      const set = byUrl.get(url) ?? new Set<Object3D>();
      set.add(clone);
      byUrl.set(url, set);
    },
    release(urls: Iterable<string>) {
      for (const url of urls) {
        clear(url);
        for (const clone of byUrl.get(url) ?? []) disposeTree(clone);
        byUrl.delete(url);
      }
    },
    urls: () => [...byUrl.keys()],
  };
}

/**
 * One registry per canvas: releases only the URLs that left `urls` on a change (the others are still drawn), and every URL
 * it loaded on unmount. Returns the `register` callback `GlbMember` takes.
 */
export function useModelRegistry(urls: readonly string[]) {
  const [registry] = useState(() => createModelRegistry());
  const register = useMemo(() => (url: string, clone: Object3D) => registry.register(url, clone), [registry]);
  const previous = useRef<string[]>([]);
  useEffect(() => {
    registry.release(previous.current.filter((u) => !urls.includes(u)));
    previous.current = [...urls];
  }, [registry, urls]);
  useEffect(() => () => registry.release([...new Set([...previous.current, ...registry.urls()])]), [registry]);
  return register;
}

/**
 * A member's model exactly as the editor draws it: the glTF is already in the normalised frame (+Z front, origin at the
 * footprint centre, MOD-0), so no scale or offset is applied here.
 */
export function GlbMember({ url, register }: { url: string; register: (url: string, clone: Object3D) => void }) {
  const { scene } = useGLTF(url);
  const clone = useMemo(() => {
    const c = scene.clone(true);
    register(url, c);
    return c;
  }, [scene, url, register]);
  return <primitive object={clone} />;
}
