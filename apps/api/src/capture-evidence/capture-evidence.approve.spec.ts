import { ConflictException } from '@nestjs/common';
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
import { PhotoModelModule } from '../photo-model/photo-model.module';
import { PhotoSetRunGuard } from '../photo-model/photo-set-run.guard';
import { PhotoModelAdminReview } from '../photo-model/photo-model-admin-review';
import { AdminModule } from '../admin/admin.module';
import { PHOTO_SET_RUN_SEAM } from './photo-set-run.seam';
import { CaptureEvidenceService } from './capture-evidence.service';
import { PHOTO_MODEL_ASSET_TIER } from './evidence-purpose';
import { ProductPhotoSetService } from './product-photo-set.service';

type Row = { id: string; productId: string; status: string; repairSourceAssetId: string | null; version: number; isCurrent: boolean; tier?: string };

/** The approve/reject transaction as the admin controller drives it, with the evidence expiry statements recorded. */
function fixture(target: Row, photoModels?: PhotoModelAdminReview, withdrawn: ReadonlySet<string> = new Set()) {
  const assets: Row[] = [target];
  const expired: unknown[][] = [];
  const statements: string[] = [];
  const order: string[] = [];
  const tx = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => { order.push('lock:product'); expect(strings.join('?')).toMatch(/FROM products/); return [{ kind: 'OBJECT' }]; }),
    $executeRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      // Review of part 10 (M3): the consent locks of a photo model's approval.
      if (strings.join('?').includes('pg_advisory_xact_lock')) { order.push(`lock:${String(values[0])}`); return 1; }
      order.push('evidence:expire');
      statements.push(strings.join('?').replace(/\s+/g, ' ').trim());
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
    // The grants read under those locks (`objectCaptureConsentVersion`): by default every person holds version 2.
    userConsent: { findMany: vi.fn(async (q: { where: { userId: string } }) => (withdrawn.has(q.where.userId) ? [] : [{ textVersion: 2, withdrawnAt: null }])) },
  };
  const prisma = { $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx) } as unknown as PrismaService;
  const audit = { record: vi.fn(async () => undefined) } as unknown as AuditService;
  const service = new CaptureEvidenceService(prisma, {} as EvidenceStorage, audit, DEFAULT_CONSENT_POLICY);
  const controller = new AdminAssetsController(prisma, audit, { presignReviewGet: vi.fn() } as unknown as StorageService, service, undefined, photoModels);
  return { controller, expired, order, statements, tx };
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

  // A fresh row each time: the fixture's claim writes into the row it is given.
  const model = (): Row => ({ id: 'model', productId: 'p', status: 'ADMIN_REVIEW', repairSourceAssetId: null, version: 3, isCurrent: false, tier: PHOTO_MODEL_ASSET_TIER });
  const facts = (over: Record<string, unknown> = {}) => ({ evidenceId: 'set-built-from', consentHolders: ['u-uploader', 'u-accepter'], setLive: true, ...over });

  it('OC-10a part 10: approving a photo-model asset expires exactly the set its accepted version was built from, after the consent locks of uploader and accepter (id order)', async () => {
    const hooks = { approvalFacts: vi.fn(async () => facts()), afterRejection: vi.fn(async () => null) };
    const f = fixture(model(), hooks as unknown as PhotoModelAdminReview);
    await f.controller.approve('model', admin);
    expect(hooks.approvalFacts).toHaveBeenCalledWith(f.tx, 'model');
    expect(f.expired).toEqual([['model'], ['set-built-from', 'p']]);
    expect(f.statements[1]).toBe("UPDATE capture_evidence SET expires_at = LEAST(expires_at, now()) WHERE id = ? AND product_id = ? AND purpose = 'PRODUCT_PHOTOS' AND purged_at IS NULL AND expires_at > now()");
    // The locks a withdrawal takes, sorted, before any evidence is touched; the facts read again under them.
    expect(f.order.filter((step) => step.startsWith('lock:consent'))).toEqual(['lock:consent:u-accepter', 'lock:consent:u-uploader']);
    expect(f.order.indexOf('lock:consent:u-uploader')).toBeLessThan(f.order.indexOf('evidence:expire'));
    expect(hooks.approvalFacts).toHaveBeenCalledTimes(2);
    expect(hooks.afterRejection).not.toHaveBeenCalled();
  });

  it('OC-10a review M1 (c): a photo model no version names any more is not approved (409 PHOTO_MODEL_NOT_LINKED); nothing expires', async () => {
    const hooks = { approvalFacts: vi.fn(async () => { throw new ConflictException({ code: 'PHOTO_MODEL_NOT_LINKED', message: 'x' }); }) };
    const f = fixture(model(), hooks as unknown as PhotoModelAdminReview);
    await expect(f.controller.approve('model', admin)).rejects.toMatchObject({ response: { code: 'PHOTO_MODEL_NOT_LINKED' } });
    expect(f.order).not.toContain('evidence:expire');
  });

  it('OC-10a review M3: photos withdrawn, or the uploader\'s or the accepter\'s consent withdrawn: 409 PHOTO_MODEL_CONSENT_GONE; nothing expires', async () => {
    for (const [name, over, withdrawn] of [
      ['set ended', { setLive: false }, []], ['uploader withdrew', {}, ['u-uploader']], ['accepter withdrew', {}, ['u-accepter']], ['accepter gone', { consentHolders: ['u-uploader'] }, []],
    ] as const) {
      const hooks = { approvalFacts: vi.fn(async () => facts(over)) };
      const f = fixture(model(), hooks as unknown as PhotoModelAdminReview, new Set(withdrawn));
      await expect(f.controller.approve('model', admin), name).rejects.toMatchObject({ response: { code: 'PHOTO_MODEL_CONSENT_GONE' } });
      expect(f.order, name).not.toContain('evidence:expire');
    }
  });

  it('OC-10a part 10: rejecting a photo model puts its run back to READY in the reject transaction, and expires nothing', async () => {
    const hooks = { photoSetForApproval: vi.fn(async () => null), afterRejection: vi.fn(async () => 'run-1') };
    const f = fixture({ id: 'model', productId: 'p', status: 'ADMIN_REVIEW', repairSourceAssetId: null, version: 3, isCurrent: false, tier: PHOTO_MODEL_ASSET_TIER }, hooks as unknown as PhotoModelAdminReview);
    await f.controller.reject('model', { reason: 'Ölçek yanlış' }, admin);
    expect(hooks.afterRejection).toHaveBeenCalledWith(f.tx, expect.objectContaining({ id: 'model', tier: 'TIER3_PHOTO_MODEL' }));
    expect(f.expired).toEqual([]);
  });

  it('OC-10a review M1 (b): without the set it was built from, approving a photo-model asset expires NO product photo set (the live one may be a newer run\'s)', async () => {
    expect(PHOTO_MODEL_ASSET_TIER).toBe('TIER3_PHOTO_MODEL');
    const f = fixture(model());
    await f.controller.approve('model', admin);
    // Its own (empty) scan rule only; the product's live set is left alone.
    expect(f.expired).toEqual([['model']]);
    expect(f.statements.some((statement) => statement.includes("purpose = 'PRODUCT_PHOTOS'"))).toBe(false);
    expect(f.order[0]).toBe('lock:product');
  });

  it('OC-10a: approving a scan, a team model or a parametric model leaves the product\'s photo set alone', async () => {
    for (const tier of ['TIER3_VENDOR_SCAN', 'TIER1_TEAM', 'TIER2_PARAMETRIC']) {
      const f = fixture({ id: 'root', productId: 'p', status: 'ADMIN_REVIEW', repairSourceAssetId: null, version: 1, isCurrent: false, tier });
      await f.controller.approve('root', admin);
      expect(f.expired).toEqual([['root']]);
      expect(f.statements[0]).toContain('WHERE asset_id = ?');
    }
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
    // OC-10a part 10: and the photo-model hooks, required too; the admin module imports the stores module that provides them.
    expect(types[5]).toBe(PhotoModelAdminReview);
    expect(optional).not.toContain(5);
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, AdminModule)).toContain(PhotoModelModule);
    expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, PhotoModelModule)).toContain(PhotoModelAdminReview);
  });

  it('the evidence module is global, exports the service, keeps EvidenceStorage private, and is part of AppModule', () => {
    expect(Reflect.getMetadata(GLOBAL_MODULE_METADATA, CaptureEvidenceModule)).toBe(true);
    expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, CaptureEvidenceModule)).toEqual([CaptureEvidenceService, ProductPhotoSetService]);
    expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, CaptureEvidenceModule)).toContain(EvidenceStorage);
    // OC-08 part 4: the upload reads the OBJECT_CAPTURE versions from the consent policy, which is not global.
    // OC-10a part 7: and the photo-model stores module, which provides the photo-set seam (`PhotoSetRunGuard`) the set service asks.
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, CaptureEvidenceModule)).toEqual([ConsentPolicyModule, PhotoModelModule]);
    expect(Reflect.getMetadata(MODULE_METADATA.EXPORTS, PhotoModelModule)).toContain(PHOTO_SET_RUN_SEAM);
    expect(Reflect.getMetadata(MODULE_METADATA.PROVIDERS, PhotoModelModule)).toContainEqual({ provide: PHOTO_SET_RUN_SEAM, useExisting: PhotoSetRunGuard });
    // The stores module imports nothing of the evidence side: no cycle.
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, PhotoModelModule) ?? []).toEqual([]);
    // AppModule is read as text: importing it would load and validate the environment (ConfigModule.forRoot).
    const app = readFileSync(resolve(__dirname, '../app.module.ts'), 'utf8');
    expect(app).toMatch(/import \{ CaptureEvidenceModule \} from '\.\/capture-evidence\/capture-evidence\.module';/);
    expect(app).toMatch(/imports: \[[\s\S]*\n {4}CaptureEvidenceModule,\n[\s\S]*\]/);
    // OC-10a part 7: the photo model job (runner, purge sweep, vendor routes) is part of the application.
    expect(app).toMatch(/import \{ PhotoModelJobModule \} from '\.\/photo-model\/photo-model-job\.module';/);
    expect(app).toMatch(/imports: \[[\s\S]*\n {4}PhotoModelJobModule,\n[\s\S]*\]/);
  });
});
