export interface HistoryRow { migration_name: string; checksum: string; finished_at: unknown; rolled_back_at: unknown; applied_steps_count?: number }
export function migrationHistoryProblems(rows: HistoryRow[], directories: { name: string; checksum: string }[]): string[];
export function readMigrationDirectories(migrationRoot: string): { name: string; checksum: string }[];
export const HISTORY_SQL: string;
