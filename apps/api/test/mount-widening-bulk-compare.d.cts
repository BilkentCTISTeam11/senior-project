export const MIGRATION: string;
export const ADDED: Record<string, string[]>;
export const WIDENED: Record<string, { allowed: string[]; default: string }>;
export function parseFingerprints(text: string): Map<string, string>;
export function compareFingerprints(
  before: Map<string, string>,
  after: Map<string, string>,
  options?: {
    second?: Map<string, string> | null;
    secondNotices?: string | null;
    migrationChecksum?: string | null;
  },
): {
  rows: { fp: string; ok: boolean; expected: string; actual: string }[];
  ok: boolean;
  verdict: string;
  mountableGained: number;
};
export function inverseSqlFrom(migrationSql: string): string;
