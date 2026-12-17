import { type Material, type Object3D } from 'three';
import { isGatedGlow, renderTagOf, restOpacityOf } from './renderTags';

/**
 * LV-8i-1b: the scene lint. Walks a scene (not into subtrees tagged `render: 'exclude'`) and lists what the hand-over could not handle
 * silently: an untagged object type the tracer cannot draw (line, points, sprite, ...), a material that is not MeshStandard/Physical
 * (live stage: a visible MeshBasic is allowed, the hand-over converts it), a colour-less mesh, an invisible object nobody tagged.
 * `stage: 'render'` is the strict check of the OUTPUT of `buildRenderScene`: no tags left to excuse anything, no non-Standard material.
 */
export type RenderLintRule = 'object-type' | 'material' | 'color-write' | 'invisible' | 'zero-opacity';

export interface RenderLintViolation {
  rule: RenderLintRule;
  /** `name (Type)` plus the ancestors' names, root first. */
  path: string;
  message: string;
}

export interface RenderLintOptions {
  stage?: 'live' | 'render';
}

const ALLOWED_PLAIN_TYPES = new Set(['Group', 'Object3D', 'Scene', 'Bone']);

const materialsOf = (mesh: Object3D): Material[] => {
  const material = (mesh as unknown as { material?: Material | Material[] }).material;
  return (Array.isArray(material) ? material : material ? [material] : []) as Material[];
};

function pathOf(object: Object3D): string {
  const names: string[] = [];
  for (let node: Object3D | null = object; node; node = node.parent) names.unshift(node.name || node.type);
  return `${names.join(' > ')} (${object.type})`;
}

export function renderSceneLint(root: Object3D, options: RenderLintOptions = {}): RenderLintViolation[] {
  const strict = options.stage === 'render';
  const out: RenderLintViolation[] = [];
  const add = (rule: RenderLintRule, object: Object3D, message: string) => out.push({ rule, path: pathOf(object), message });
  const visit = (object: Object3D) => {
    const tag = renderTagOf(object);
    if (tag === 'exclude' && !strict) return;
    const flags = object as unknown as Record<string, unknown>;
    if (!object.visible && !(tag === 'keep' && !strict)) add('invisible', object, 'visible = false and not tagged render:exclude or render:keep');
    // LV-8i: drei Line / Edges are Line2 (a Mesh subclass with a ShaderMaterial): they count as lines, not meshes.
    if (flags.isLine || flags.isLineSegments2 || flags.isPoints || flags.isSprite) {
      add('object-type', object, `${object.type} is not tagged render:exclude`);
    } else if (flags.isMesh) {
      for (const material of materialsOf(object)) {
        const m = material as unknown as Record<string, unknown>;
        if (!(m.isMeshStandardMaterial || (!strict && m.isMeshBasicMaterial && material.visible !== false)))
          add('material', object, `material ${material.type} is not MeshStandard/Physical`);
        // S7-07d: an on lamp's flush disc before a bake writes no colour live (the bake gate) and is still a render emitter.
        if (material.colorWrite === false && (strict || !isGatedGlow(object))) add('color-write', object, 'colorWrite = false mesh not tagged render:exclude or gatedGlow');
        if (material.visible === false) add('invisible', object, 'material.visible = false mesh not tagged render:exclude');
        // LV-8i: a fade loop's opacity 0 is excused when the material stored its resting opacity (the hand-over restores it).
        if (material.opacity === 0 && material.transparent && (strict || restOpacityOf(material.userData) === undefined)) add('zero-opacity', object, 'opacity 0 mesh not tagged render:exclude');
      }
    } else if (!(flags.isLight || flags.isCamera || ALLOWED_PLAIN_TYPES.has(object.type))) {
      add('object-type', object, `${object.type} is not a Group, Mesh, Light or Camera and is not tagged render:exclude`);
    }
    for (const child of object.children) visit(child);
  };
  visit(root);
  return out;
}
