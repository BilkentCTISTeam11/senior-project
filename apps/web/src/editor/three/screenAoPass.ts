import { type Camera, Color, DoubleSide, type Mesh, type Object3D, type Scene, type WebGLRenderer, type WebGLRenderTarget } from 'three';
import { GTAOPass } from 'three/examples/jsm/postprocessing/GTAOPass.js';
import { renderTagOf } from '../render/renderTags';
import { hiddenFromScreenAoPrePass } from './screenAo';

/** Clear colour of the normal target: a view-space normal facing the camera (as `GTAOPass` clears it). */
const NORMAL_CLEAR = 0x7777ff;

/**
 * S7-07e: `GTAOPass` used only as an AO producer (spec A2, review item 1).
 *
 * - Constructed normally (`setGBuffer` with an external texture crashes in r186), then `_renderGBuffer = false`: the pass's own
 *   pre-pass only hides points and lines, so this class renders its own normal/depth pre-pass into `normalRenderTarget`,
 *   with `hiddenFromScreenAoPrePass` (and render-excluded subtrees) hidden and the override material double-sided.
 * - `output = Off`: nothing is drawn to the screen; `gtaoMap` (the denoised AO) and `normalRenderTarget.depthTexture` (the
 *   low-resolution depth for the material's upsample) are what the materials read.
 */
export class ScreenAoPass extends GTAOPass {
  /** Created by the `GTAOPass` constructor (`setGBuffer()`); missing from @types/three. */
  declare normalRenderTarget: WebGLRenderTarget;
  private readonly hidden: Object3D[] = [];
  private readonly clearScratch = new Color();

  constructor(scene: Scene, camera: Camera) {
    super(scene, camera, 1, 1);
    this.output = GTAOPass.OUTPUT.Off;
    (this as unknown as { _renderGBuffer: boolean })._renderGBuffer = false;
    this.normalMaterial.side = DoubleSide;
  }

  /** The low-resolution depth the AO was computed from. */
  get aoDepth() {
    return this.normalRenderTarget.depthTexture!;
  }

  /** The render targets, for the one-time framebuffer check. */
  get targets(): WebGLRenderTarget[] {
    return [this.normalRenderTarget, this.gtaoRenderTarget, this.pdRenderTarget];
  }

  /** Resizes only when the size changed (the targets are reallocated). */
  resize(width: number, height: number): void {
    if (width === this.width && height === this.height) return;
    this.setSize(width, height);
  }

  setRadius(radius: number): void {
    const uniforms = this.gtaoMaterial.uniforms as { radius: { value: number } };
    if (uniforms.radius.value !== radius) this.updateGtaoMaterial({ radius });
  }

  /** Hides what casts no AO; returns the objects it hid (restored by `restorePrePass`). */
  hidePrePass(root: Object3D): Object3D[] {
    const hidden = this.hidden;
    const visit = (object: Object3D) => {
      if (!object.visible) return;
      const flags = object as Object3D & { isPoints?: boolean; isLine?: boolean; isLine2?: boolean; isSprite?: boolean; isMesh?: boolean };
      if (
        renderTagOf(object) === 'exclude' ||
        object.userData.ledWash === true ||
        flags.isPoints ||
        flags.isLine ||
        flags.isLine2 ||
        flags.isSprite ||
        (flags.isMesh && hiddenFromScreenAoPrePass(object as Mesh))
      ) {
        object.visible = false;
        hidden.push(object);
        return;
      }
      for (const child of object.children) visit(child);
    };
    visit(root);
    return hidden;
  }

  restorePrePass(): void {
    for (const object of this.hidden) object.visible = true;
    this.hidden.length = 0;
  }

  /** The normal/depth pre-pass, then GTAO and the denoise. Leaves the render target unset by the caller's next call. */
  produce(renderer: WebGLRenderer): void {
    const scene = this.scene as Scene;
    const background = scene.background;
    const clearColor = renderer.getClearColor(this.clearScratch);
    const clearAlpha = renderer.getClearAlpha();
    const autoClear = renderer.autoClear;
    this.hidePrePass(scene);
    try {
      scene.background = null;
      renderer.setRenderTarget(this.normalRenderTarget);
      renderer.autoClear = false;
      renderer.setClearColor(NORMAL_CLEAR, 1);
      renderer.clear();
      scene.overrideMaterial = this.normalMaterial;
      renderer.render(scene, this.camera);
    } finally {
      scene.overrideMaterial = null;
      scene.background = background;
      this.restorePrePass();
      renderer.autoClear = autoClear;
      renderer.setClearColor(clearColor, clearAlpha);
    }
    this.render(renderer, null as never, null as never, 0, false);
  }

  override dispose(): void {
    super.dispose();
    // Review item 1: `GTAOPass.dispose` leaves these two.
    this.gtaoMaterial.dispose();
    this.blendMaterial.dispose();
  }
}
