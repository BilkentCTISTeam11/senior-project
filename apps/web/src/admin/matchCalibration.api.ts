import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api, apiDownload } from '../api/client';

/**
 * M9-4 P1d (docs/tasks/mobile/M9-4-P1d-calibration-spec.md): the owner-only calibration admin API (`/admin/match-calibration`).
 * Hand-written types (the web does not import @keyif/api-client). The page is SUPER_ADMIN only and behind `VITE_ROOM_MATCH_CALIBRATION`.
 */
export const CALIBRATION_ENABLED = import.meta.env.VITE_ROOM_MATCH_CALIBRATION === '1';
export type CalibrationLabel = 'SAME' | 'SIMILAR' | 'DIFFERENT' | 'SKIP';
export type TaskState = 'open' | 'done' | 'skipped' | 'all';

export interface CalibrationCandidate {
  rank: number;
  productId: string;
  name: string | null;
  thumbnailUrl: string | null;
  score: number;
  components: Record<string, number | null>;
  sizeDeltaCm: { w: number; d: number; h: number } | null;
  fits: boolean;
  label: CalibrationLabel | null;
}

export interface CalibrationTask {
  key: string;
  roomId: string;
  roomName: string;
  runId: string;
  capturedId: string;
  groupId: string | null;
  groupSize: number;
  category: string;
  family: string;
  basis: 'photo' | 'size';
  tier: string;
  approximate: boolean;
  matchOnly: boolean;
  reasonTr: string;
  cropCount: number;
  box: { w: number; d: number; h: number } | null;
  /** The newest review state of this object in the owner's designs: a hint, never a label. */
  review: { state: string; productId: string | null } | null;
  candidates: CalibrationCandidate[];
}

export interface TaskPage {
  items: CalibrationTask[];
  nextCursor: string | null;
  progress: { total: number; labelled: number; skipped: number; remaining: number };
}

export interface FamilyReport {
  family: string;
  n: number;
  same: number;
  similar: number;
  different: number;
  skipped: number;
  tAuto: number | null;
  precisionAtT: number | null;
  precisionSameOnlyAtT: number | null;
  coverage: number | null;
  nAtT: number;
  cpLower: number | null;
  publicEligible: boolean;
  looN: number;
  looPrecision: number | null;
  looCoverage: number | null;
  status: 'ok' | 'insufficient' | 'no-threshold' | 'unstable' | 'unconfirmed';
}

export interface ThresholdReport {
  matcherVersion: string;
  minN: number;
  minPrecision: number;
  families: FamilyReport[];
  overall: { n: number; autoN: number; coverage: number | null; precision: number | null };
  excluded: { sizeBasis: number; approximate: number; matchOnly: number; notFits: number; lowerRanks: number };
  photoRows: number;
  scoring: { embedders: string[]; catalogueVersions: number };
  digest: string;
  tAuto: Record<string, number>;
}

export interface ThresholdConfig {
  id: string;
  status: 'PROPOSED' | 'APPROVED' | 'SUPERSEDED' | 'REJECTED';
  matcherVersion: string;
  params: { tAuto: Record<string, number>; minN: number; minPrecision: number; basis: string; embedder?: string; autoApply?: boolean; sourceUserIds?: string[] };
  evidence: ThresholdReport;
  digest: string;
  createdAt: string;
  decidedAt: string | null;
}

export interface CalibrationStatus {
  matcherVersion: string;
  sourceAccounts: number;
  rooms: number;
  minN: number;
  minPrecision: number;
  approved: ThresholdConfig | null;
  proposed: ThresholdConfig | null;
}

export interface TuningView {
  matcherVersion: string;
  reference: { tChoose: number; sizeOnlyExtra: number; approxMinSize: number; r1DecideMargin: number };
  r1: {
    answered: number;
    decidedWithoutCard: number;
    sweep: { margin: number; decided: number; correct: number; wrong: number; stillAsked: number }[];
    terms: { term: string; hoodN: number; hoodMean: number | null; acN: number; acMean: number | null }[];
  };
  approxBands: { from: number; to: number; n: number; positive: number; different: number }[];
  ranking: {
    families: { family: string; objects: number; top1Positive: number | null; bestOf3Positive: number | null; meanFirstPositiveRank: number | null }[];
    bands: { basis: string; from: number; to: number; n: number; positive: number; precision: number | null }[];
  };
}

export interface CropUrl {
  url: string;
  expiresAt: string;
  index: number;
  count: number;
}

const BASE = '/admin/match-calibration';
export const calibrationKey = ['admin', 'match-calibration'] as const;
const key = calibrationKey;

export const useCalibrationStatus = () => useQuery({ queryKey: [...key, 'status'], queryFn: () => api<CalibrationStatus>(`${BASE}/status`), retry: false });

export type TaskBasis = 'photo' | 'size';
export function useCalibrationTasks(state: TaskState, basis: TaskBasis, family: string | null, cursor: string | null) {
  const qs = new URLSearchParams({ state, basis, ...(family ? { family } : {}), ...(cursor ? { cursor } : {}) });
  return useQuery({ queryKey: [...key, 'tasks', state, basis, family, cursor], queryFn: () => api<TaskPage>(`${BASE}/tasks?${qs}`), retry: false, staleTime: 0, refetchOnWindowFocus: false });
}

export interface LabelEntry { productId: string; label: CalibrationLabel | 'CLEAR' }
export const putLabels = (runId: string, capturedId: string, labels: LabelEntry[]) =>
  api<{ saved: number; cleared: number }>(`${BASE}/labels`, { method: 'PUT', body: { runId, capturedId, labels } });

export const fetchCropUrl = (runId: string, capturedId: string, index: number) =>
  api<CropUrl>(`${BASE}/crop-url`, { method: 'POST', body: { runId, capturedId, index } });

export const useThresholdReport = (matcherVersion?: string) =>
  useQuery({ queryKey: [...key, 'thresholds', matcherVersion ?? 'current'], queryFn: () => api<ThresholdReport>(`${BASE}/thresholds${matcherVersion ? `?matcherVersion=${encodeURIComponent(matcherVersion)}` : ''}`), retry: false, staleTime: 0 });

export const useTuning = () => useQuery({ queryKey: [...key, 'tuning'], queryFn: () => api<TuningView>(`${BASE}/tuning`), retry: false, staleTime: 0 });

export const useConfigs = () => useQuery({ queryKey: [...key, 'configs'], queryFn: () => api<ThresholdConfig[]>(`${BASE}/thresholds/configs`), retry: false, staleTime: 0 });

export function useProposeThresholds() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (matcherVersion: string) => api<ThresholdConfig>(`${BASE}/thresholds/propose`, { method: 'POST', body: { matcherVersion } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
}

export function useApproveConfig() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (v: { id: string; digest: string }) => api<ThresholdConfig>(`${BASE}/thresholds/configs/${v.id}/approve`, { method: 'POST', body: { digest: v.digest, confirm: true, autoApply: true } }),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
}

export function useRevokeConfig() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<ThresholdConfig>(`${BASE}/thresholds/configs/${id}/revoke`, { method: 'POST', body: {} }),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
}

export function useRejectConfig() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api<ThresholdConfig>(`${BASE}/thresholds/configs/${id}/reject`, { method: 'POST', body: {} }),
    onSuccess: () => qc.invalidateQueries({ queryKey: key }),
  });
}

export const downloadExport = (format: 'csv' | 'json', matcherVersion?: string) =>
  apiDownload(`${BASE}/export?format=${format}${matcherVersion ? `&matcherVersion=${encodeURIComponent(matcherVersion)}` : ''}`, `match-labels.${format}`);
