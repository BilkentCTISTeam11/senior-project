import { afterEach, describe, expect, it, vi } from 'vitest';
import { Mesh, MeshStandardMaterial, PMREMGenerator, Scene, Texture, type WebGLRenderer, type WebGLRenderTarget } from 'three';
import { disposeEditorEnvironment, editorEnvironment, rebuildEditorEnvironment } from './editorEnvironment';

const renderer = () => ({}) as unknown as WebGLRenderer;
const fakeTarget = () => ({ texture: new Texture(), dispose: vi.fn() }) as unknown as WebGLRenderTarget;

afterEach(() => vi.restoreAllMocks());

describe('editor environment', () => {
  it('prefilters once per renderer and caches it', () => {
    const fromScene = vi.spyOn(PMREMGenerator.prototype, 'fromScene').mockImplementation(() => fakeTarget());
    vi.spyOn(PMREMGenerator.prototype, 'dispose').mockImplementation(() => undefined);
    const gl = renderer();
    expect(editorEnvironment(gl)).toBe(editorEnvironment(gl));
    expect(fromScene).toHaveBeenCalledTimes(1);
    editorEnvironment(renderer());
    expect(fromScene).toHaveBeenCalledTimes(2);
  });

  it('disposes and forgets it, so the next use builds a fresh one', () => {
    const targets: WebGLRenderTarget[] = [];
    vi.spyOn(PMREMGenerator.prototype, 'fromScene').mockImplementation(() => {
      targets.push(fakeTarget());
      return targets[targets.length - 1]!;
    });
    vi.spyOn(PMREMGenerator.prototype, 'dispose').mockImplementation(() => undefined);
    const gl = renderer();
    const first = editorEnvironment(gl);
    disposeEditorEnvironment(gl);
    expect(targets[0]!.dispose).toHaveBeenCalledTimes(1);
    expect(editorEnvironment(gl)).not.toBe(first);
  });

  it('after a context restore swaps the old texture on the scene materials for the new one', () => {
    vi.spyOn(PMREMGenerator.prototype, 'fromScene').mockImplementation(() => fakeTarget());
    vi.spyOn(PMREMGenerator.prototype, 'dispose').mockImplementation(() => undefined);
    const gl = renderer();
    const old = editorEnvironment(gl);
    const metal = new MeshStandardMaterial({ metalness: 1, envMap: old });
    const plain = new MeshStandardMaterial();
    const scene = new Scene();
    scene.add(new Mesh(undefined, metal), new Mesh(undefined, plain));
    rebuildEditorEnvironment(gl, scene);
    expect(metal.envMap).toBe(editorEnvironment(gl));
    expect(metal.envMap).not.toBe(old);
    expect(plain.envMap).toBeNull();
  });
});
