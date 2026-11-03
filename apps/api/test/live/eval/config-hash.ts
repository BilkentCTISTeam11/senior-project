import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import { briefPrefix } from '../../../src/ai/propose/stages/brief';
import { relationsPrefix, repairPrefix } from '../../../src/ai/propose/stages/relations';
import { notesPrefix } from '../../../src/ai/propose/stages/notes';
import { selectionPrefix } from '../../../src/ai/propose/stages/selection';
import { hashOf, sha256 } from './hash';

export const REPO_ROOT = resolve(__dirname, '../../../../..');
/** The code whose change makes a different experiment. The harness's own specs are excluded so editing them keeps the hash. */
const DIFF_PATHS = ['apps/api/src', 'packages/scene-engine', 'packages/scene-schema'];
const DIFF_EXCLUDE = ':(exclude)apps/api/src/ai/eval';

/** Environment knobs that change what a cell does (not the matrix, split, repeat, run id, label or cap: `cellKey` has the repeat). */
export const BEHAVIOUR_ENV = ['AI_EVAL_MODE', 'AI_EVAL_REUSE_BRIEF', 'AI_MODEL'] as const;

export interface ConfigParts {
  headSha: string;
  diffHash: string;
  env: Record<string, string>;
  promptHashes: Record<string, string>;
  model: string;
  briefsHash: string;
  /** Set for `AI_EVAL_MATRIX=hard` only: the hard briefs and rooms live outside the diff paths and `briefs.json`. */
  hardProbesHash?: string;
  /** Set for `AI_EVAL_MATRIX=hardsuite` only (AI-07 E9): the hard-suite briefs and frozen rooms. */
  hardSuiteHash?: string;
  /** AI-17b (rev 2 item 9): the production relations chunk threshold (`CHUNK_MAX_ITEMS`); the env override is in `env`. */
  chunkMaxItems?: number;
}

/** `config.hash = sha256(HEAD sha, diff hash, env knobs, prompt hashes, model, briefs.json hash)`. */
export const configHash = (parts: ConfigParts): string => hashOf(parts);

export const cellKeyOf = (p: { briefId: string; templateKey: string; configHash: string; catalogueHash: string; repeat: number }): string =>
  hashOf([p.briefId, p.templateKey, p.configHash, p.catalogueHash, p.repeat]);

export function promptHashes(): Record<string, string> {
  return {
    brief: sha256(briefPrefix()), selection: sha256(selectionPrefix), relations: sha256(relationsPrefix), repair: sha256(repairPrefix),
    notes: sha256(notesPrefix),
  };
}

const git = (args: string[]): string => execFileSync('git', args, { cwd: REPO_ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

/** HEAD, the hash of the working-tree diff (tracked changes plus the content of untracked files) and its `--stat`. */
export function gitState(): { headSha: string; diffHash: string; diffStat: string } {
  const scope = ['--', ...DIFF_PATHS, DIFF_EXCLUDE];
  const headSha = git(['rev-parse', 'HEAD']).trim();
  const diff = git(['diff', 'HEAD', ...scope]);
  const untracked = git(['ls-files', '--others', '--exclude-standard', ...scope]).split('\n').filter(Boolean).sort()
    .map((file) => `${file}:${sha256(readFileSync(resolve(REPO_ROOT, file), 'utf8'))}`);
  return { headSha, diffHash: sha256(`${diff}\n${untracked.join('\n')}`), diffStat: git(['diff', '--stat', 'HEAD', ...scope]).trim() };
}

/**
 * AI-07 E10e-c: knobs that change what a cell does but enter the config only when set, so every earlier run keeps its config hash.
 * `AI_EVAL_COMPACT=off` turns compact-first A3 off (the "off" arm of the candidate-set measurement).
 */
/** AI-20c: `AI_EVAL_FURNISH_FROM` and `AI_EVAL_BRIEF_TEXT` (furnished-room cells) enter the hash only when set. */
export const OPTIONAL_BEHAVIOUR_ENV = ['AI_EVAL_COMPACT', 'AI_EVAL_CHUNK_MAX_ITEMS', 'AI_EVAL_FURNISH_FROM', 'AI_EVAL_BRIEF_TEXT'] as const;

export function behaviourEnv(env: NodeJS.ProcessEnv): Record<string, string> {
  return {
    ...Object.fromEntries(BEHAVIOUR_ENV.map((k) => [k, env[k] ?? ''])),
    ...Object.fromEntries(OPTIONAL_BEHAVIOUR_ENV.flatMap((k) => (env[k] ? [[k, env[k]!]] : []))),
  };
}
