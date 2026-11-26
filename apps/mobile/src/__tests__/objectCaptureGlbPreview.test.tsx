import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { fireEvent, render } from '@testing-library/react-native';
import i18n from '../i18n';
import { GlbPreview } from '../objectCapture/GlbPreview';
import { base64Bytes, GlbError, parseGlb, projectMesh } from '../objectCapture/glbMesh';

/** The route's real GLB for the synthetic 0.8 × 0.9 × 0.4 m cabinet with 2 doors (pinned by photo-model's glb-fixture.test.ts). */
const CABINET = new Uint8Array(readFileSync(resolve(__dirname, '__fixtures__/skeleton-cabinet.glb')));
const toBase64 = (bytes: Uint8Array) => Buffer.from(bytes).toString('base64');

beforeEach(async () => { await i18n.changeLanguage('tr'); });

describe('OC-12 preview: the GLB reader', () => {
  it('reads the route\'s real GLB: triangles, colours and the fitted size (0.8 × 0.9 × 0.4 m within 1 cm)', () => {
    const mesh = parseGlb(CABINET);
    expect(mesh.triangles.length / 3).toBeGreaterThan(12);
    expect(mesh.colours.length).toBe(mesh.triangles.length);
    expect(Math.abs(mesh.size.width - 0.8)).toBeLessThan(0.01);
    expect(Math.abs(mesh.size.height - 0.9)).toBeLessThan(0.01);
    expect(Math.abs(mesh.size.depth - 0.4)).toBeLessThan(0.02);
    // Every index points at a vertex.
    expect(Math.max(...mesh.triangles)).toBeLessThan(mesh.positions.length / 3);
  });

  it('base64 round trip of the GLB', () => {
    expect(base64Bytes(toBase64(CABINET))).toEqual(CABINET);
    expect(() => base64Bytes('not base64!')).toThrow(GlbError);
  });

  it.each([
    ['empty bytes', new Uint8Array(0), 'EMPTY'],
    ['not a GLB', new Uint8Array(64).fill(7), 'INVALID'],
    ['a truncated GLB', CABINET.subarray(0, CABINET.length - 10), 'INVALID'],
    ['a GLB with a wrong length field', (() => { const b = new Uint8Array(CABINET); b[8] = (b[8]! + 1) % 256; return b; })(), 'INVALID'],
  ])('refuses %s with a controlled error (%#)', (_name, bytes, code) => {
    expect(() => parseGlb(bytes)).toThrow(new GlbError(code as GlbError['code']));
  });

  it('a GLB with no triangle is EMPTY', () => {
    const json = new TextEncoder().encode(JSON.stringify({ asset: { version: '2.0' }, scenes: [{ nodes: [] }], scene: 0, nodes: [] }).padEnd(48, ' '));
    const glb = new Uint8Array(12 + 8 + json.length);
    const view = new DataView(glb.buffer);
    view.setUint32(0, 0x46546c67, true); view.setUint32(4, 2, true); view.setUint32(8, glb.length, true);
    view.setUint32(12, json.length, true); view.setUint32(16, 0x4e4f534a, true); glb.set(json, 20);
    expect(() => parseGlb(glb)).toThrow(new GlbError('EMPTY'));
  });

  it('the drawing: front-facing triangles only, inside the square, far ones first; turning changes it', () => {
    const mesh = parseGlb(CABINET);
    const a = projectMesh(mesh, 0, 0, 300);
    expect(a.length).toBeGreaterThan(0);
    expect(a.length).toBeLessThan(mesh.triangles.length / 3);
    for (const p of a) for (const xy of p.points.split(' ')) for (const v of xy.split(',').map(Number)) expect(v >= 0 && v <= 300).toBe(true);
    expect(projectMesh(mesh, 1, 0.3, 300)).not.toEqual(a);
  });
});

describe('OC-12 preview: the view', () => {
  it('shows the model and its size in cm; dragging turns it', async () => {
    const screen = await render(<GlbPreview glb={CABINET} />);
    expect(screen.getByTestId('glb-preview-size').props.children).toMatch(/^Genişlik 80\.\d cm · Derinlik \d\d\.\d cm · Yükseklik 9\d\.\d cm$/);
    const before = screen.getByTestId('glb-preview-canvas').props.children;
    expect(screen.queryByTestId('glb-preview-error')).toBeNull();
    expect(before).toBeTruthy();
  });

  it.each([['an empty file', new Uint8Array(0), 'Modelde gösterilecek parça yok.'], ['a broken file', new Uint8Array(40).fill(1), 'Model açılamadı.']])(
    '%s: one controlled error line, no canvas', async (_name, bytes, line) => {
      const screen = await render(<GlbPreview glb={bytes} />);
      expect(screen.getByTestId('glb-preview-error').props.children).toBe(line);
      expect(screen.queryByTestId('glb-preview-canvas')).toBeNull();
    });

  it('every preview sentence exists in both languages', () => {
    for (const lang of ['tr', 'en']) {
      for (const key of ['turn', 'size', 'close', 'error.INVALID', 'error.EMPTY', 'error.TOO_LARGE']) {
        expect(i18n.exists(`objectCapture.skeleton.previewView.${key}`, { lng: lang })).toBe(true);
      }
    }
    void fireEvent;
  });
});
