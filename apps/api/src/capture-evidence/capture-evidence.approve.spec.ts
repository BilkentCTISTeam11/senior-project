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
import type { AppConfigService } from '../config/app-config.service';
import { DEFAULT_CONSENT_POLICY, legalConsentTexts } from '../users/consent';
import { DRAFT_ERA_SHA, objectCaptureTextSha } from '../../test/helpers/object-capture-texts';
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
function fixture(target: Row, photoModels?: PhotoModelAdminReview, withdrawn: ReadonlySet<string> = new Set(), draftEra: ReadonlySet<string> = new Set()) {
  const assets: Row[] = [target];
  const expired: unknown[][] = [];
  const statements: string[] = [];
  const order: string[] = [];
  const tx = {
    $queryRaw: vi.fn(async (strings: TemplateStringsArray) => {
      if (strings.join('?').includes('current_has_drape')) return [{ current_has_drape: false, target_has_drape: false }]; // CV2-24 4c drape guard
      order.push('lock:product'); expect(strings.join('?')).toMatch(/FROM products/); return [{ kind: 'OBJECT' }]; }),
    $executeRaw: vi.fn(async (strings: TemplateStringsArray, ...values: unknown[]) => {
      // Review of part 10 (M3): the consent locks of a photo model's approval.
      if (strings.join('?').includes('pg_advisory_xact_lock')) { order.push(`lock:${String(values[0])}`); return 1; }
      order.push('evidence:expire');
      statements.push(strings.join('?').replace(/\s+/g, ' ').trim());
      expect(strings.join('?')).toMatch(/UPDATE capture_evidence SET expires_at = LEAST\(expires_at, date_trunc\('milliseconds', now\(\)\)\)/);
      // Review M1: the scan rule takes every version of the scan (`scanRootsOf`, its text pinned here); recorded by its root id.
      expired.push(values.map((value) => {
        const nested = value as { strings?: readonly string[]; values?: unknown[] } | null;
        if (!nested || typeof nested !== 'object' || !Array.isArray(nested.strings)) return value;
        expect(nested.strings.join('?').replace(/\s+/g, ' ').trim()).toBe(
          'SELECT s.id FROM assets_3d h JOIN assets_3d s ON s.product_id = h.product_id AND s.repair_source_asset_id IS NULL AND (s.id = h.id OR s.raw_object_key = h.raw_object_key) WHERE h.id = ?');
        return nested.values![0];
      })); return 1;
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
    // The grants read under those locks (`objectCaptureConsentVersion`): by default every person holds the shipped version-2 tr
    // text (its real sha256); a person in `draftEra` holds version 2 under a wording that is no shipped text's (OC-08d review).
    userConsent: {
      findMany: vi.fn(async (q: { where: { userId: string } }) => (withdrawn.has(q.where.userId) ? []
        : [{ textVersion: 2, withdrawnAt: null, locale: 'tr', textSha256: draftEra.has(q.where.userId) ? DRAFT_ERA_SHA : objectCaptureTextSha(2, 'tr') }])),
    },
  };
  const prisma = { $transaction: async <T>(fn: (t: typeof tx) => Promise<T>) => fn(tx) } as unknown as PrismaService;
  const audits: unknown[] = [];
  const audit = { record: vi.fn(async (entry: unknown) => { order.push('audit'); audits.push(entry); }) } as unknown as AuditService;
  const service = new CaptureEvidenceService(prisma, {} as EvidenceStorage, audit, DEFAULT_CONSENT_POLICY, legalConsentTexts, { isProduction: false } as AppConfigService);
  const controller = new AdminAssetsController(prisma, audit, { presignReviewGet: vi.fn() } as unknown as StorageService, service, undefined, photoModels);
  return { controller, expired, order, statements, tx, audits, service, prisma, audit };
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
  const facts = (over: Record<string, unknown> = {}) => ({ evidenceId: 'set-built-from', consentHolders: ['u-uploader', 'u-accepter'], setLive: true, runId: 'run-1', acceptId: 'acc-1', ...over });
  /** The admin hooks with `approvalFacts` answering `answers` in turn (the last repeats), each call recorded in the fixture's order. */
  const hooksOf = (order: () => string[], ...answers: Record<string, unknown>[]) => {
    let call = 0;
    return {
      approvalFacts: vi.fn(async () => { order().push(`facts:${call}`); return answers[Math.min(call++, answers.length - 1)]; }),
      endRunAfterApproval: vi.fn(async () => { order().push('run:end'); return true; }),
      afterRejection: vi.fn(async () => null),
    };
  };

  it('OC-10a part 10: approving a photo-model asset expires exactly the set its accepted version was built from, after the consent locks of uploader and accepter (id order)', async () => {
    let order: string[] = [];
    const hooks = hooksOf(() => order, facts());
    const f = fixture(model(), hooks as unknown as PhotoModelAdminReview);
    order = f.order;
    await f.controller.approve('model', admin);
    expect(hooks.approvalFacts).toHaveBeenCalledWith(f.tx, 'model');
    expect(f.expired).toEqual([['model'], ['set-built-from', 'p']]);
    expect(f.statements[1]).toBe("UPDATE capture_evidence SET expires_at = LEAST(expires_at, date_trunc('milliseconds', now())) WHERE id = ? AND product_id = ? AND purpose = 'PRODUCT_PHOTOS' AND purged_at IS NULL AND expires_at > now()");
    // The facts, the locks a withdrawal takes (sorted), the facts read AGAIN under them, then the expiry, then the run's end.
    expect(f.order.filter((step) => /^(facts|lock:consent|evidence|run)/.test(step))).toEqual([
      'facts:0', 'lock:consent:u-accepter', 'lock:consent:u-uploader', 'facts:1', 'evidence:expire', 'evidence:expire', 'run:end',
    ]);
    expect(hooks.approvalFacts).toHaveBeenCalledTimes(2);
    expect(hooks.afterRejection).not.toHaveBeenCalled();
    // Review of 82ad7418 (P2): the run ends in the approve transaction; (m1) the audit entry names the set, the accept and the run.
    expect(hooks.endRunAfterApproval).toHaveBeenCalledWith(f.tx, 'run-1');
    expect(f.audits).toEqual([expect.objectContaining({
      action: 'asset.approve', metadata: expect.objectContaining({ photoSetId: 'set-built-from', acceptId: 'acc-1', runId: 'run-1', runEnded: true }),
    })]);
  });

  it('review of 82ad7418: live before the consent locks, gone under them (a withdrawal committed while the approve waited): 409, nothing expires, the run is not ended', async () => {
    for (const [name, gone] of [['set ended', { setLive: false }], ['accepter gone', { consentHolders: ['u-uploader'] }]] as const) {
      let order: string[] = [];
      const hooks = hooksOf(() => order, facts(), facts(gone));
      const f = fixture(model(), hooks as unknown as PhotoModelAdminReview);
      order = f.order;
      await expect(f.controller.approve('model', admin), name).rejects.toMatchObject({ response: { code: 'PHOTO_MODEL_CONSENT_GONE' } });
      // The second read is the one that decided, and it came after both locks.
      expect(f.order.filter((step) => /^(facts|lock:consent)/.test(step)), name).toEqual(['facts:0', 'lock:consent:u-accepter', 'lock:consent:u-uploader', 'facts:1']);
      expect(f.order, name).not.toContain('evidence:expire');
      expect(hooks.endRunAfterApproval, name).not.toHaveBeenCalled();
    }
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

  it('OC-08d consent review: an uploader or accepter whose version-2 grant is of another wording (a draft-era sha): 409 PHOTO_MODEL_CONSENT_GONE; nothing expires', async () => {
    for (const person of ['u-uploader', 'u-accepter']) {
      const hooks = { approvalFacts: vi.fn(async () => facts({})) };
      const f = fixture(model(), hooks as unknown as PhotoModelAdminReview, new Set(), new Set([person]));
      await expect(f.controller.approve('model', admin), person).rejects.toMatchObject({ response: { code: 'PHOTO_MODEL_CONSENT_GONE' } });
      expect(f.order, person).not.toContain('evidence:expire');
    }
  });

  it('OC-10a part 10: rejecting a photo model puts its run back to READY in the reject transaction, and expires nothing', async () => {
    const hooks = { photoSetForApproval: vi.fn(async () => null), afterRejection: vi.fn(async () => 'run-1') };
    const f = fixture({ id: 'model', productId: 'p', status: 'ADMIN_REVIEW', repairSourceAssetId: null, version: 3, isCurrent: false, tier: PHOTO_MODEL_ASSET_TIER }, hooks as unknown as PhotoModelAdminReview);
    await f.controller.reject('model', { reason: 'Ölçek yanlış' }, admin);
    expect(hooks.afterRejection).toHaveBeenCalledWith(f.tx, expect.objectContaining({ id: 'model', tier: 'TIER3_PHOTO_MODEL' }));
    expect(f.expired).toEqual([]);
  });

  it('review of 82ad7418 (m3): without the photo-model hooks a photo-model asset is NOT approved (503 PHOTO_MODEL_REVIEW_UNAVAILABLE, fails closed); nothing is written', async () => {
    expect(PHOTO_MODEL_ASSET_TIER).toBe('TIER3_PHOTO_MODEL');
    const f = fixture(model());
    await expect(f.controller.approve('model', admin)).rejects.toMatchObject({ status: 503, response: { code: 'PHOTO_MODEL_REVIEW_UNAVAILABLE' } });
    expect(f.order).not.toContain('evidence:expire');
    expect(f.audits).toEqual([]);
    expect(f.order[0]).toBe('lock:product');
    // Nor without the evidence service (the grants could not be read).
    const g = fixture(model());
    const bare = new AdminAssetsController(g.prisma, g.audit, { presignReviewGet: vi.fn() } as unknown as StorageService, undefined, undefined, hooksOf(() => [], facts()) as unknown as PhotoModelAdminReview);
    await expect(bare.approve('model', admin)).rejects.toMatchObject({ response: { code: 'PHOTO_MODEL_REVIEW_UNAVAILABLE' } });
    expect(g.audits).toEqual([]);
  });

  it('OC-10a review M1 (b), at the service: without the set it was built from, the expiry of a photo-model approval touches NO product photo set (the live one may be a newer run\'s)', async () => {
    const f = fixture(model());
    await f.service.expireForApprovedAsset(f.tx as never, { id: 'model', repairSourceAssetId: null, productId: 'p', tier: PHOTO_MODEL_ASSET_TIER }, null);
    // Its own (empty) scan rule only; the product's live set is left alone.
    expect(f.expired).toEqual([['model']]);
    expect(f.statements.some((statement) => statement.includes("purpose = 'PRODUCT_PHOTOS'"))).toBe(false);
  });

  it('OC-10a: approving a scan, a team model or a parametric model leaves the product\'s photo set alone', async () => {
    for (const tier of ['TIER3_VENDOR_SCAN', 'TIER1_TEAM', 'TIER2_PARAMETRIC']) {
      const f = fixture({ id: 'root', productId: 'p', status: 'ADMIN_REVIEW', repairSourceAssetId: null, version: 1, isCurrent: false, tier });
      await f.controller.approve('root', admin);
      expect(f.expired).toEqual([['root']]);
      expect(f.statements[0]).toContain('WHERE asset_id IN (?) AND purged_at IS NULL AND expires_at > now()');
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
    // The stores module imports nothing of the evidence side: no cycle. Review of 82ad7418 (m2): only the consent policy, a
    // leaf module that imports nothing of the app.
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, PhotoModelModule) ?? []).toEqual([ConsentPolicyModule]);
    expect(Reflect.getMetadata(MODULE_METADATA.IMPORTS, ConsentPolicyModule) ?? []).toEqual([]);
    // AppModule is read as text: importing it would load and validate the environment (ConfigModule.forRoot).
    const app = readFileSync(resolve(__dirname, '../app.module.ts'), 'utf8');
    expect(app).toMatch(/import \{ CaptureEvidenceModule \} from '\.\/capture-evidence\/capture-evidence\.module';/);
    expect(app).toMatch(/imports: \[[\s\S]*\n {4}CaptureEvidenceModule,\n[\s\S]*\]/);
    // OC-10a part 7: the photo model job (runner, purge sweep, vendor routes) is part of the application.
    expect(app).toMatch(/import \{ PhotoModelJobModule \} from '\.\/photo-model\/photo-model-job\.module';/);
    expect(app).toMatch(/imports: \[[\s\S]*\n {4}PhotoModelJobModule,\n[\s\S]*\]/);
  });
});
