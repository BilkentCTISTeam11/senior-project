import { createReadStream } from 'node:fs';
import { createInterface } from 'node:readline';
import pg from 'pg';
import { z } from 'zod';
import { backfill, countPending, EMBEDDERS, embeddingSourceOfImage, insertVector, SIGLIP2_BASE_MODEL } from './vectors.js';

/**
 * Ops CLI of the catalogue vector table (M9-4 §3.4). Run through the `vector-backfill` compose service (profile `ops`):
 *
 *   plan   --revision <rev>                          counts the images that lack a vector (reads only)
 *   run    --embedder <name> [--limit N] --yes ...   embeds pending catalogue images (--embedder siglip2-onnx; needs ROOM_MATCH_EMBEDDER_MODEL and _SHA256)
 *   import --file vectors.jsonl --revision <rev> ... writes precomputed vectors, one JSON per line {"imageId","vec":[768],"lab":[L,a,b]}
 *
 * Reads are the default. Anything that writes needs `--yes` and `--expect-database <name>` (it must equal the connected database), so a wrong
 * DATABASE_URL cannot write by accident. It never touches the bucket and calls no paid service. Idempotent: an existing
 * (image, model, revision) row is kept. Every catalogue import run is followed by one `run` for the new images.
 */
const env = z.object({
  DATABASE_URL: z.string().min(1),
  // Compose passes an empty string for an unset variable.
  ASSET_PUBLIC_URL: z.string().optional().transform((v) => v?.trim() || undefined).pipe(z.string().url().optional()),
}).parse(process.env);

const USAGE = 'usage: vectors-cli plan|run|import --revision <rev> [--model siglip2-base] [--embedder <name>] [--file <jsonl>] [--limit N] [--yes --expect-database <name>]';

function parseArgs(argv: string[]): { command: string; flags: Map<string, string | true> } {
  const [command = '', ...rest] = argv;
  const flags = new Map<string, string | true>();
  for (let i = 0; i < rest.length; i++) {
    const a = rest[i]!;
    if (!a.startsWith('--')) throw new Error(`unexpected argument '${a}'. ${USAGE}`);
    const name = a.slice(2);
    if (name === 'yes') { flags.set(name, true); continue; }
    const value = rest[++i];
    if (value === undefined || value.startsWith('--')) throw new Error(`--${name} needs a value`);
    flags.set(name, value);
  }
  return { command, flags };
}

async function main(): Promise<number> {
  const { command, flags } = parseArgs(process.argv.slice(2));
  if (!['plan', 'run', 'import'].includes(command)) { console.error(USAGE); return 2; }
  const known = ['model', 'revision', 'embedder', 'file', 'limit', 'yes', 'expect-database'];
  for (const name of flags.keys()) if (!known.includes(name)) throw new Error(`unsupported flag --${name}`);
  const model = String(flags.get('model') ?? SIGLIP2_BASE_MODEL);
  if (model !== SIGLIP2_BASE_MODEL) throw new Error(`--model must be ${SIGLIP2_BASE_MODEL} (the only embedding space with an index)`);
  const revision = flags.get('revision');
  const write = command !== 'plan';
  const yes = flags.get('yes') === true;
  if (write && yes && typeof flags.get('expect-database') !== 'string') throw new Error('--yes needs --expect-database <name>');

  const pool = new pg.Pool({ connectionString: env.DATABASE_URL, max: 2 });
  try {
    const actual = (await pool.query<{ db: string }>('SELECT current_database() AS db')).rows[0]!.db;
    if (write && yes && flags.get('expect-database') !== actual) throw new Error('--expect-database does not match the connected database; nothing was written');
    if (typeof revision !== 'string' || !/^[0-9a-f]{7,64}$/.test(revision)) throw new Error('--revision must be the weights revision (7-64 hex characters)');
    const counts = await countPending(pool, model, revision);
    console.log(JSON.stringify({ command, database: actual, model, revision, ...counts, write: write && yes }));
    if (command === 'plan' || !yes) { if (write) console.log('dry run: add --yes (and --expect-database) to write'); return 0; }

    if (command === 'import') {
      const file = flags.get('file');
      if (typeof file !== 'string') throw new Error('import needs --file');
      const line = z.object({ imageId: z.string().min(1), vec: z.array(z.number()).length(768), lab: z.tuple([z.number(), z.number(), z.number()]).optional() });
      let written = 0; let kept = 0; let refused = 0;
      for await (const raw of createInterface({ input: createReadStream(file), crlfDelay: Infinity })) {
        if (!raw.trim()) continue;
        const row = line.parse(JSON.parse(raw));
        // The source is read from the catalogue, never from the file: an image whose source or licence is not allowed is refused.
        const source = await embeddingSourceOfImage(pool, row.imageId);
        if (!source) { refused++; continue; }
        if (await insertVector(pool, { imageId: row.imageId, model, revision, source, vec: row.vec, lab: row.lab ?? null })) written++; else kept++;
      }
      console.log(JSON.stringify({ written, kept, refused }));
      return 0;
    }

    const name = flags.get('embedder');
    const make = typeof name === 'string' ? EMBEDDERS[name] : undefined;
    if (!make) { console.error(`no embedder '${String(name)}' is registered (registered: ${Object.keys(EMBEDDERS).join(', ')})`); return 2; }
    if (!env.ASSET_PUBLIC_URL) throw new Error('ASSET_PUBLIC_URL is required to fetch the catalogue images');
    const embedder = await make();
    if (embedder.model !== model || embedder.revision !== revision) throw new Error('the embedder is not the --model/--revision asked for');
    const limit = Math.min(Math.max(Number(flags.get('limit') ?? 500), 1), 5000);
    const result = await backfill(pool, embedder, { limit, assetPublicUrl: env.ASSET_PUBLIC_URL });
    console.log(JSON.stringify(result));
    return result.failed > 0 && result.written === 0 ? 1 : 0;
  } finally {
    await pool.end();
  }
}

main().then((code) => process.exit(code), (error: Error) => { console.error(`vectors-cli: ${error.message.split('\n')[0]}`); process.exit(1); });
