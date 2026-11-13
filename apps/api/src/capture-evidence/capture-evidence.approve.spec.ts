import { GLOBAL_MODULE_METADATA, MODULE_METADATA, OPTIONAL_DEPS_METADATA, PARAMTYPES_METADATA } from '@nestjs/common/constants';
import { describe, expect, it, vi } from 'vitest';
import { AdminAssetsController } from '../admin/admin-assets.controller';
import { readFileSync } from 'node:fs';
import { resolve } from 'node:path';
import type { AuditService } from '../audit/audit.service';
import type { AuthUser } from '../auth/auth.types';
import type { PrismaService } from '../prisma/prisma.service';
import { EvidenceStorage } from '../storage/evidence-storage.service';
import type { StorageService } from '../storage/storage.service';
import { DEFAULT_CONSENT_POLICY } from '../users/consent';
import { ConsentPolicyModule } from '../users/consent-policy.module';
import { CaptureEvidenceModule } from './capture-evidence.module';
import { CaptureEvidenceService } from './capture-evidence.service';

type Row = { id: string; productId: string; status: string; repairSourceAssetId: string | null; version: number; isCurrent: boolean };

/** The approve/reject transaction as the admin controller drives it, with the evidence expiry statements recorded. */
function fixture(target: Row) {
  const assets: Row[] = [target];
  const expired: unknown[][] = [];
  const order: string[] = [];
  const tx = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => { order.push('lock:product'); expect(strings.join('?')).toMatch(/FROM products/); return [{ kind: 'OBJECT' }]; }),
    $executeRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      order.push('evidence:expire');
      expect(strings.join('?')).toMatch(/UPDATE capture_evidence SET expires_at = LEAST\(expires_at, now\(\)\)/);
      expired.push(values); return 1;
    }),
    asset3D: {
      findUnique: vi.fn(async () => ({ productId: target.productId })),
      updateMany: vi.fn(async (q: { where: { id?: string | { not: string }; status?: string }; data: Partial<Row> }) => {
        order.push('asset:write');
        const rows = assets.filter(a => (typeof q.where.id === 'string' ? a.id === q.where.id : a.id !== (q.where.id as { not: string } | undefined)?.not) && (!q.where.status || a.status === q.where.status));
        rows.forEach(a => Object.assign(a, q.data)); return { count: rows.length };
      }),
      findUniqueOrThrow: vi.fn(async () => ({ ...target, product: { name: 'Koltuk' }, recessDepth: null, recessShape: null, boundsHeight: null })),
      count: vi.fn(async () => 1),
    },
    modelRequest: { findUnique: vi.fn(async () => null), updateMany: vi.fn(async () => ({ count: 0 })) },
  };
  const prisma = { $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx) } as unknown as PrismaService;
  const audit = { record: vi.fn(async () => undefined) } as unknown as AuditService;
  const service = new CaptureEvidenceService(prisma, {} as EvidenceStorage, audit, DEFAULT_CONSENT_POLICY);
  const controller = new AdminAssetsController(prisma, audit, { presignReviewGet: vi.fn() } as unknown as StorageService, service);
  return { controller, expired, order };
}
const admin = { id: 'admin-1' } as AuthUser;

describe('OC-05 approve and reject hooks', () => {
  it('approving a root scan expires its own evidence inside the approve transaction, after the locks', async () => {
    const f = fixture({ id: 'root', productId: 'p', status: 'ADMIN_REVIEW', repairSourceAssetId: null, version: 1, isCurrent: false });
    await f.controller.approve('root', admin);
    expect(f.expired).toEqual([['root']]);
    expect(f.order.indexOf('evidence:expire')).toBeGreaterThan(f.order.indexOf('asset:write'));
    expect(f.order[0]).toBe('lock:product');
  });

  it('approving a repair child expires the evidence of the scan it came from', async () => {
    const f = fixture({ id: 'child', productId: 'p', status: 'ADMIN_REVIEW', repairSourceAssetId: 'root', version: 2, isCurrent: false });
    await f.controller.approve('child', admin);
    expect(f.expired).toEqual([['root']]);
  });

  it('rejecting expires nothing', async () => {
    const f = fixture({ id: 'root', productId: 'p', status: 'ADMIN_REVIEW', repairSourceAssetId: null, version: 1, isCurrent: false });
    await f.controller.reject('root', { reason: 'Ölçek yanlış' }, admin);
    expect(f.expired).toEqual([]);
  });
});

describe('OC-05 wiring: the approve hook cannot be silently absent in the app', () => {
  it('AdminAssetsController takes CaptureEvidenceService as a required (non-@Optional) dependency', () => {
    const types = Reflect.getMetadata(PARAMTYPES_METADATA, AdminAssetsController) as unknown[];
    expect(types[3]).toBe(CaptureEvidenceService);
    const optional = (Reflect.getMetadata(OPTIONAL_DEPS_METADATA, AdminAssetsController) as number[] | undefined) ?? [];
    expect(optional).not.toContain(3);
  });

  it('the evidence module is global, exports the service, keeps EvidenceStorage private, and is part of AppModule', () => {
    expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, CaptureEvidenceModule)).toBe(true);
    expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, CaptureEvidenceModule)).toEqual([CaptureEvidenceService]);
    expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, CaptureEvidenceModule)).toContain(EvidenceStorage);
    // OC-08 part 4: the upload reads the OBJECT_CAPTURE versions from the consent policy, which is not global.
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, CaptureEvidenceModule)).toEqual([ConsentPolicyModule]);
    // AppModule is read as text: importing it would load and validate the environment (ConfigModule.forRoot).
    const app = readFileSync(resolve(__dirname, '../app.module.ts'), 'utf8');
    expect(app).toMatch(/import \{ CaptureEvidenceModule \} from '\.\/capture-evidence\/capture-evidence\.module';/);
    expect(app).toMatch(/imports: \[[\s\S]*\n {4}CaptureEvidenceModule,\n[\s\S]*\]/);
  });
});
