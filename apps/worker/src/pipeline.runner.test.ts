/** OC-02: a dead Blender runner is plumbing, not the vendor's file: assets end FAILED (retried), repairs take their infrastructure path. */
import { rmSync } from 'node:fs';
import type * as FsModule from 'node:fs';
import type * as OsModule from 'node:os';
import { connect, type Socket } from 'node:net';
import { afterAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { ProcessAssetJob, RepairAssetJob } from '@keyif/jobs';
import { sha256, type AnalysisReport } from './repair/contracts.js';

const m = vi.hoisted(() => {
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const fs = require('node:fs') as typeof FsModule;
  // eslint-disable-next-line @typescript-eslint/no-require-imports
  const os = require('node:os') as typeof OsModule;
  const dir = fs.mkdtempSync(`${os.tmpdir()}/oc02-pipe-`);
  fs.chmodSync(dir, 0o755);
  return {
    dir,
    config: { BLENDER_MODE: 'runner', BLENDER_SOCKET_PATH: `${dir}/blender.sock`, BLENDER_RUNNER_TOKEN: 'unit-test-token-0123456789abcdefghijklmnop',
      BLENDER_THREADS: 2, ASSET_MAX_TRIANGLES: 50_000,
      ASSET_MAX_FILE_BYTES: 5_242_880, ASSET_MAX_TEXTURE_PX: 2048, MOBILE_MAX_TRIANGLES: 25_000, MOBILE_MAX_TEXTURE_PX: 1024,
      REPAIR_TASK_TIMEOUT_MS: 900_000, SCAN_CHECKPOINT_TIMEOUT_MS: 480_000, SCAN_REPAIR_VERSION: 'v1' },
    updateAsset: vi.fn(), assertObjectAssetTarget: vi.fn(), getScanTarget: vi.fn(), getRepairTarget: vi.fn(), claimRepair: vi.fn(),
    heartbeatRepair: vi.fn(), finishRepair: vi.fn(), markRepairUnavailable: vi.fn(), getObject: vi.fn(), putObject: vi.fn(),
  };
});
vi.mock('./config.js', () => ({ config: m.config }));
vi.mock('./model-child.js', () => import('../test/support/in-process-model.js'));
vi.mock('./db.js', () => ({ ...m, pool: { query: vi.fn() } }));
vi.mock('./storage.js', () => ({ getObject: m.getObject, putObject: m.putObject, putReviewObject: vi.fn() }));
vi.mock('./repair/repair.js', async () => {
  // The real job path down to the socket: what repair.ts sends to blenderWorkspace.
  const { blenderWorkspace } = await import('./convert.js');
  return { repairScan: async (glb: Buffer, report: unknown, signal?: AbortSignal) => {
    await blenderWorkspace(glb, 'glb', 'repair', ['model.glb', 'metrics.json'], [JSON.stringify(report)], signal);
    throw new Error('unreachable');
  }, repairScanV2: vi.fn() };
});
import { BlenderInfrastructureError, startBlenderRunner } from './convert.js';
import { handleJob } from './pipeline.js';
import { encodeFrame, FrameReader } from './blender-runner/runner-link.js';

/** A runner that dies as soon as a job arrives (its container stopped, a crash, an OOM kill of the runner). */
let runner: Socket | undefined;
async function dyingRunner() {
  const socket = connect(m.config.BLENDER_SOCKET_PATH);
  await new Promise(resolve => socket.once('connect', resolve));
  socket.write(encodeFrame('H', Buffer.from(m.config.BLENDER_RUNNER_TOKEN)));
  const reader = new FrameReader(() => ({ kind: 'J', cap: 1 << 24 }), () => socket.destroy());
  socket.on('data', chunk => { try { reader.push(chunk); } catch { socket.destroy(); } });
  socket.on('error', () => {});
  runner = socket;
  await new Promise(resolve => setTimeout(resolve, 20));
}
const log = { info: vi.fn(), warn: vi.fn(), error: vi.fn(), debug: vi.fn() };
const declared = { width: 1, depth: 1, height: 1 };
const input = Buffer.from('normalized');
const analysis: AnalysisReport = {
  schemaVersion: 1, inputHash: sha256(input), units: 'm', bounds: { min: [-.5, 0, -.5], max: [.5, 1, .5], ...declared },
  meshCount: 1, componentCount: 1, triangleCount: 10, surfaceArea: 5, boundaryEdgeCount: 4,
  nonManifoldEdgeCount: 0, branchedBoundaryCount: 0, loops: [], omittedLoopCount: 0,
  baseCoverage: 0, openBase: true, symmetry: { x: { score: null, matchedFraction: null, missingSide: null, missingAreaFraction: null },
    z: { score: null, matchedFraction: null, missingSide: null, missingAreaFraction: null }, bestPlane: null },
  safetyLimitsHit: false, selector: 'heuristic-v1', strategy: { strategy: 'cap_base' }, operations: ['cap_base'], skipReasons: [],
};

beforeEach(async () => {
  vi.clearAllMocks();
  m.assertObjectAssetTarget.mockResolvedValue(undefined);
  m.updateAsset.mockResolvedValue(undefined);
  m.getScanTarget.mockResolvedValue({ tier: 'TIER3_VENDOR_SCAN', repairSourceAssetId: null, declared });
  m.getRepairTarget.mockResolvedValue({ status: 'PENDING', normalizedInputKey: 'immutable/source', analysis, declared });
  m.claimRepair.mockResolvedValue('token'); m.heartbeatRepair.mockResolvedValue(true); m.finishRepair.mockResolvedValue(true);
  m.getObject.mockResolvedValue(input);
  await startBlenderRunner(() => {});
  if (!runner || runner.destroyed) await dyingRunner();
});
afterAll(async () => { runner?.destroy(); await (await startBlenderRunner()).close(); rmSync(m.dir, { recursive: true, force: true }); });

describe('a dead Blender runner', () => {
  it.each(['FBX', 'USDZ'] as const)('ends a %s upload FAILED and rethrows for the BullMQ retry, never REJECTED', async (sourceFormat) => {
    const job: ProcessAssetJob = { type: 'process-asset', assetId: 'asset', productId: 'product', rawObjectKey: 'raw', sourceFormat, declared };
    await expect(handleJob(job, log as never)).rejects.toBeInstanceOf(BlenderInfrastructureError);
    expect(m.updateAsset).toHaveBeenLastCalledWith('asset', expect.objectContaining({ status: 'FAILED' }));
    expect(m.updateAsset).not.toHaveBeenCalledWith('asset', expect.objectContaining({ status: 'REJECTED' }));
  });

  it('sends a repair down its infrastructure path (FAILED, retried by reconciliation), not SKIPPED_BLENDER_UNAVAILABLE', async () => {
    const job: RepairAssetJob = { type: 'repair-asset', assetId: 'child', productId: 'product', sourceAssetId: 'source', inputHash: sha256(input), algorithmVersion: 'heuristic-v1' };
    await expect(handleJob(job, log as never)).rejects.toBeInstanceOf(BlenderInfrastructureError);
    expect(m.finishRepair).toHaveBeenCalledWith('child', 'token', expect.objectContaining({ status: 'FAILED',
      rejectionReason: expect.stringContaining('REPAIR_INFRASTRUCTURE') }), { state: 'FAILED' });
  });
});
