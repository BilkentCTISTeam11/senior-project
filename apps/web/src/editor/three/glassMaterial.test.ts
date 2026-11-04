import { describe, expect, it } from 'vitest';
import { MeshPhysicalMaterial, MeshStandardMaterial } from 'three';
import { isGlassMaterial, nameWords } from './glassMaterial';

describe('isGlassMaterial (task 57-B)', () => {
  it('detects transmission', () => {
    expect(isGlassMaterial(new MeshPhysicalMaterial({ transmission: 0.9 }))).toBe(true);
    expect(isGlassMaterial(new MeshPhysicalMaterial({ transmission: 0 }))).toBe(false);
  });

  it('detects see-through transparency, but not an opaque material marked transparent for fading', () => {
    expect(isGlassMaterial(new MeshStandardMaterial({ transparent: true, opacity: 0.35 }))).toBe(true);
    expect(isGlassMaterial(new MeshStandardMaterial({ transparent: true, opacity: 1 }))).toBe(false);
    expect(isGlassMaterial(new MeshStandardMaterial({ transparent: false, opacity: 0.35 }))).toBe(false);
  });

  it('detects glass by material or mesh name', () => {
    expect(isGlassMaterial(new MeshStandardMaterial({ name: 'Glass' }))).toBe(true);
    expect(isGlassMaterial(new MeshStandardMaterial({ name: 'window_glazing' }))).toBe(true);
    expect(isGlassMaterial(new MeshStandardMaterial(), 'Pane_2')).toBe(true);
    expect(isGlassMaterial(new MeshStandardMaterial(), 'Upper Panes')).toBe(true);
    expect(isGlassMaterial(new MeshStandardMaterial({ name: 'Cam' }))).toBe(true);
    expect(isGlassMaterial(new MeshStandardMaterial({ name: 'kapi-cam' }))).toBe(true);
    expect(isGlassMaterial(undefined, 'GlassPane')).toBe(true);
  });

  it('does not take frames, panels or cameras for glass', () => {
    expect(isGlassMaterial(new MeshStandardMaterial({ name: 'Frame' }), 'Frame')).toBe(false);
    expect(isGlassMaterial(new MeshStandardMaterial({ name: 'DoorPanel' }), 'Panel')).toBe(false);
    expect(isGlassMaterial(new MeshStandardMaterial({ name: 'Camera' }), 'Camber')).toBe(false);
    expect(isGlassMaterial(null)).toBe(false);
  });

  it('splits camelCase names into words before matching', () => {
    expect(nameWords('WindowPane_02')).toEqual(['window', 'pane', '02']);
    expect(nameWords('KAPI CAMI')).toEqual(['kapi', 'cami']);
    expect(isGlassMaterial(undefined, 'WindowPane')).toBe(true);
    expect(isGlassMaterial(undefined, 'DoorCam')).toBe(true);
    expect(isGlassMaterial(undefined, 'Pane2')).toBe(true);
    expect(isGlassMaterial(new MeshStandardMaterial({ name: 'KapıCamı' }))).toBe(true);
    expect(isGlassMaterial(undefined, 'Campaign')).toBe(false);
    expect(isGlassMaterial(undefined, 'Paneling')).toBe(false);
  });

  it('errs toward opaque: a frame named after its glass is not glass, glass named after its frame is', () => {
    expect(isGlassMaterial(new MeshStandardMaterial(), 'Cam_Frame')).toBe(false);
    expect(isGlassMaterial(new MeshStandardMaterial(), 'GlassFrame')).toBe(false);
    expect(isGlassMaterial(new MeshStandardMaterial({ name: 'CamCerceve' }))).toBe(false);
    expect(isGlassMaterial(new MeshStandardMaterial(), 'Frame_Glass')).toBe(true);
    expect(isGlassMaterial(new MeshStandardMaterial(), 'FrameCam')).toBe(true);
    // A see-through material still counts whatever the frame-ish name.
    expect(isGlassMaterial(new MeshStandardMaterial({ transparent: true, opacity: 0.3 }), 'Cam_Frame')).toBe(true);
  });
});
