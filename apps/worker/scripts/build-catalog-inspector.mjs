/** Offline build using the already-pinned tsup/esbuild installation. No dependency install. */
import process from 'node:process';
import console from 'node:console';
import { TextEncoder, parseArgs } from 'node:util';
import { createRequire, builtinModules } from 'node:module';
import { fileURLToPath, URL } from 'node:url';
import { resolve, relative } from 'node:path';
import { mkdir, lstat, open, readFile, chmod } from 'node:fs/promises';
import { createHash } from 'node:crypto';
const root = fileURLToPath(new URL('../../../', import.meta.url));
const packageRequire = createRequire(
  new URL('../../../packages/catalog-manifest/package.json', import.meta.url),
);
const toolRequire = createRequire(packageRequire.resolve('tsup'));
const { build } = toolRequire('esbuild');
const { values } = parseArgs({
  options: { 'out-dir': { type: 'string' } },
  strict: true,
  allowPositionals: false,
});
if (values['out-dir'] === '') throw new Error('invalid_output_directory');
const outputDir =
  values['out-dir'] === undefined ? '/tmp/cv2-05a-bundle' : resolve(values['out-dir']);
const externalPackages = [
  'sharp',
  '@gltf-transform/core',
  '@gltf-transform/extensions',
  '@gltf-transform/functions',
  'meshoptimizer',
];
const allowedBuiltins = new Set([
  'node:fs',
  'node:fs/promises',
  'node:path',
  'node:url',
  'node:crypto',
  'node:child_process',
]);
const result = await build({
  absWorkingDir: root,
  entryPoints: ['apps/worker/src/catalog/bundle-entry.ts'],
  bundle: true,
  write: false,
  format: 'cjs',
  platform: 'node',
  target: 'node22',
  outfile: 'catalog-inspector.cjs',
  metafile: true,
  sourcemap: false,
  logLevel: 'silent',
  alias: {
    // CV2-16g1a: the pure G1a door tables (names) are their own subpath; the longer alias is listed first.
    '@keyif/catalog-manifest/opening-g1a': resolve(root, 'packages/catalog-manifest/src/opening-g1a.ts'),
    // CV2-16g3a: the pure set registry (g1a doors, g3a curtains) is its own subpath too.
    '@keyif/catalog-manifest/opening-sets': resolve(root, 'packages/catalog-manifest/src/opening-sets.ts'),
    '@keyif/catalog-manifest': resolve(root, 'packages/catalog-manifest/src/index.ts'),
    '@keyif/jobs': resolve(root, 'packages/jobs/src/index.ts'),
  },
  external: externalPackages,
  define: { CATALOG_INSPECTOR_BUNDLE: 'true', 'import.meta.url': '__catalogBundleUrl' },
  banner: { js: 'const __catalogBundleUrl = require("node:url").pathToFileURL(__filename).href;' },
  plugins: [
    {
      name: 'catalogue-offline-boundary',
      setup(build) {
        build.onResolve({ filter: /.*/ }, (args) => {
          const bareBuiltin = builtinModules.includes(args.path) || args.path.startsWith('node:');
          if (bareBuiltin && !allowedBuiltins.has(args.path)) throw new Error('forbidden_builtin');
          if (
            /(?:^|\/)(?:config|db|storage|pipeline)(?:\.|\/|$)|dotenv|prisma|bullmq|ioredis|aws-sdk|^pg(?:\/|$)|^undici(?:\/|$)/.test(
              args.path,
            )
          )
            throw new Error('forbidden_import');
          return undefined;
        });
      },
    },
  ],
});
for (const input of Object.keys(result.metafile.inputs)) {
  const path = relative(root, resolve(root, input)).replaceAll('\\', '/');
  if (
    !/^(?:apps\/worker\/src\/(?:catalog\/[^/]+\.ts|glb(?:-limits)?\.ts)|packages\/catalog-manifest\/src\/[^/]+\.ts|packages\/jobs\/src\/(?:index|room-match-population)\.ts|node_modules\/.*\/zod\/)/.test(
      path,
    ) ||
    path.endsWith('.test.ts')
  )
    throw new Error('forbidden_bundle_input');
}
const externalImports = [
  ...new Set(
    Object.values(result.metafile.outputs).flatMap((o) =>
      o.imports.filter((i) => i.external).map((i) => i.path),
    ),
  ),
].sort();
if (externalImports.some((path) => !externalPackages.includes(path) && !allowedBuiltins.has(path)))
  throw new Error('forbidden_external');
if (result.outputFiles.length !== 1) throw new Error('expected_single_bundle');
const bytes = result.outputFiles[0].contents;
const sha256 = createHash('sha256').update(bytes).digest('hex');
await mkdir(outputDir, { recursive: true, mode: 0o700 });
const directory = await lstat(outputDir);
if (!directory.isDirectory() || directory.isSymbolicLink() || directory.uid !== process.getuid())
  throw new Error('unsafe_output_directory');
await chmod(outputDir, 0o700);
async function writeArtifact(path, data) {
  let handle;
  try {
    handle = await open(path, 'wx', 0o600);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    const stat = await lstat(path);
    if (
      !stat.isFile() ||
      stat.nlink !== 1 ||
      stat.uid !== process.getuid() ||
      !(await readFile(path)).equals(data)
    )
      throw new Error('output_exists', { cause: error });
    await chmod(path, 0o600);
    return;
  }
  try {
    await handle.writeFile(data);
  } finally {
    await handle.close();
  }
}
const basename = `catalog-inspector-${sha256.slice(0, 16)}.cjs`;
const bundle = resolve(outputDir, basename);
await writeArtifact(bundle, bytes);
await writeArtifact(`${bundle}.sha256`, new TextEncoder().encode(`${sha256}  ${basename}\n`));
console.log(
  JSON.stringify(
    {
      bundle,
      sha256,
      bytes: bytes.length,
      externalImports,
      inputCount: Object.keys(result.metafile.inputs).length,
    },
    null,
    2,
  ),
);
