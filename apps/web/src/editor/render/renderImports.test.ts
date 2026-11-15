import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join, relative, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';

/**
 * LV-8i-1c: the import graph keeps the tracer out of the editor's entry chunk. `renderTracer.ts` is the ONLY module that imports the path
 * tracer, `three/webgpu`, the denoiser or the BVH library, and it is reached only through a dynamic `import()` (in `renderDefaults.ts`),
 * itself reached only through the render view's dynamic import (in `RenderEntry.tsx`). The build check (entry chunk free of tracer code, with
 * and without the flag) is in the task's report; this test is the fast guard for the same rule.
 */
const SRC = fileURLToPath(new URL('../..', import.meta.url));
const HEAVY = /^(three\/webgpu|three\/tsl|three\/addons(\/.*)?|three-gpu-pathtracer(\/.*)?|oidn-webgpu|three-mesh-bvh(\/.*)?|xatlas-web|@petamoriken\/float16)$/;

function walk(dir: string): string[] {
  return readdirSync(dir).flatMap((name) => {
    const path = join(dir, name);
    if (statSync(path).isDirectory()) return name === 'node_modules' ? [] : walk(path);
    return /\.(ts|tsx)$/.test(name) && !/\.(test|spec)\.(ts|tsx)$/.test(name) && !name.endsWith('.d.ts') ? [path] : [];
  });
}
const files = walk(SRC).map((path) => ({ path, rel: relative(SRC, path).split(sep).join('/'), text: readFileSync(path, 'utf8') }));

/** Static imports and re-exports (`import x from 'm'`, `import 'm'`, `export * from 'm'`), not `import('m')`. */
function staticImports(text: string): string[] {
  const out: string[] = [];
  for (const m of text.matchAll(/^\s*(?:import|export)\s+(?:type\s+)?(?:[^'";]*?\sfrom\s+)?['"]([^'"]+)['"]/gm)) out.push(m[1]!);
  return out;
}
const dynamicImports = (text: string): string[] => [...text.matchAll(/\bimport\(\s*['"]([^'"]+)['"]\s*\)/g)].map((m) => m[1]!);

describe('render import graph', () => {
  it('finds the source files this test is about', () => {
    const rels = files.map((f) => f.rel);
    expect(rels).toContain('editor/render/renderTracer.ts');
    expect(rels).toContain('editor/render/renderSession.ts');
    expect(rels.length).toBeGreaterThan(100);
  });

  it('only renderTracer.ts imports the tracer, the WebGPU build of three, the denoiser or the BVH library (statically or dynamically)', () => {
    const offenders = files
      .filter((f) => f.rel !== 'editor/render/renderTracer.ts')
      .filter((f) => [...staticImports(f.text), ...dynamicImports(f.text)].some((spec) => HEAVY.test(spec)))
      .map((f) => f.rel);
    // the older dev-only code is gone; nothing else may take them (drei brings its own three-mesh-bvh, which only it imports)
    expect(offenders).toEqual([]);
    const tracer = files.find((f) => f.rel === 'editor/render/renderTracer.ts')!;
    const specs = staticImports(tracer.text);
    expect(specs).toEqual(expect.arrayContaining(['three/webgpu', 'three-gpu-pathtracer/webgpu', 'oidn-webgpu']));
  });

  it('nothing imports renderTracer.ts statically; renderDefaults.ts is the only dynamic importer', () => {
    const staticOffenders = files.filter((f) => staticImports(f.text).some((spec) => /(^|\/)renderTracer$/.test(spec))).map((f) => f.rel);
    expect(staticOffenders).toEqual([]);
    const dynamic = files.filter((f) => dynamicImports(f.text).some((spec) => /(^|\/)renderTracer$/.test(spec))).map((f) => f.rel);
    expect(dynamic).toEqual(['editor/render/renderDefaults.ts']);
  });

  it('renderDefaults.ts (the tracer\'s only door) is imported only by the render view, and the view only through a dynamic import', () => {
    const defaultsImporters = files.filter((f) => staticImports(f.text).some((spec) => /(^|\/)renderDefaults$/.test(spec))).map((f) => f.rel);
    expect(defaultsImporters).toEqual(['editor/render/RenderView.tsx']);
    const viewStatic = files.filter((f) => staticImports(f.text).some((spec) => /(^|\/)RenderView$/.test(spec))).map((f) => f.rel);
    expect(viewStatic).toEqual([]);
    const viewDynamic = files.filter((f) => dynamicImports(f.text).some((spec) => /(^|\/)RenderView$/.test(spec))).map((f) => f.rel);
    expect(viewDynamic).toEqual(['editor/render/RenderEntry.tsx']);
  });

  it('the session, the capability check and the tracer types import no GPU library (they run, and are tested, without one)', () => {
    for (const rel of ['editor/render/renderSession.ts', 'editor/render/gpuCapability.ts', 'editor/render/renderTracerTypes.ts', 'editor/render/exposure.ts']) {
      const file = files.find((f) => f.rel === rel)!;
      const specs = staticImports(file.text).filter((spec) => !spec.startsWith('.'));
      for (const spec of specs) expect(['three'], `${rel} imports ${spec}`).toContain(spec);
      // `three` is imported as a type only
      for (const m of file.text.matchAll(/^import\s+(?!type)[^;]*from\s+'three'/gm)) throw new Error(`${rel} imports three at runtime: ${m[0]}`);
    }
  });

  it('the editor entry points reach Render only behind a literal VITE_RENDER check', () => {
    for (const rel of ['editor/EditorShell.tsx', 'editor/chrome/CameraMenu.tsx', 'editor/three/Viewport.tsx']) {
      const file = files.find((f) => f.rel === rel)!;
      expect(file.text, rel).toContain("import.meta.env.VITE_RENDER === 'true'");
    }
  });

  it('no render source names a third-party origin (the weights and the wasm-free tracer are same-origin)', () => {
    const offenders = files
      .filter((f) => f.rel.startsWith('editor/render/'))
      .filter((f) => /['"`]https?:\/\//.test(f.text))
      .map((f) => f.rel);
    expect(offenders).toEqual([]);
    const tracer = files.find((f) => f.rel === 'editor/render/renderTracer.ts')!;
    expect(tracer.text).toContain("from './weights/rt_hdr_alb_nrm.tza?url'");
    expect(tracer.text).not.toMatch(/\bfetch\(|new Worker\(|importScripts\(/);
  });
});
