import type { MutableRefObject } from 'react';
import type { Object3D } from 'three';
import { renderTag } from './renderTags';

/**
 * LV-8i: tags an object `render: 'keep'` from its ref instead of a `userData` prop, for a source an existing test finds by "has no userData"
 * (the shell's floor mesh). Merges into the object's own userData; the ref is stored as usual.
 */
export function keepRef<T extends Object3D>(target: MutableRefObject<T | null>): (object: T | null) => void {
  return (object) => {
    target.current = object;
    if (object?.userData) Object.assign(object.userData, renderTag('keep'));
  };
}
