import { expect, test, type Page } from '@playwright/test';

const checkoutId = '12345678-1234-4123-8123-123456789012';
const orderId = '12345678-1234-4123-8123-123456789013';
const siblingId = '12345678-1234-4123-8123-123456789014';
const vendorId = '12345678-1234-4123-8123-123456789015';
const photoId = '12345678-1234-4123-8123-123456789016';
const date = '2026-12-10T12:00:00Z';
const disputeGuidance = 'https://ticaret.gov.tr/tuketici/tuketici-hakem-heyetleri/tuketici-hakem-heyetlerine-iliskin-bilgilendirme-metni';
const apiRoute = /^https?:\/\/[^/]+\/api\/v1\//;
const receipt = { orderId, trackingNumber: 'TRACK-204', shippedAt: date, photos: [{ id: photoId }] };
const jpeg = Buffer.from(
  '/9j/2wBDAAYEBQYFBAYGBQYHBwYIChAKCgkJChQODwwQFxQYGBcUFhYaHSUfGhsjHBYWICwgIyYnKSopGR8tMC0oMCUoKSj/2wBDAQcHBwoIChMKChMoGhYaKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCgoKCj/wAARCAACAAIDASIAAhEBAxEB/8QAFQABAQAAAAAAAAAAAAAAAAAAAAf/xAAUEAEAAAAAAAAAAAAAAAAAAAAA/8QAFQEBAQAAAAAAAAAAAAAAAAAABgj/xAAUEQEAAAAAAAAAAAAAAAAAAAAA/9oADAMBAAIRAxEAPwCdABykX//Z',
  'base64',
);

async function signIn(page: Page, role: 'VENDOR_USER' | 'END_USER') {
  const token = `fixture.${Buffer.from(JSON.stringify({
    sub: `fixture-${role}`, role, email: 'fixture@example.test', exp: 4102444800,
    ...(role === 'VENDOR_USER' && { vendorId, vendorRole: 'OWNER', vendorStatus: 'APPROVED' }),
  })).toString('base64url')}.fixture`;
  await page.addInitScript((accessToken) => localStorage.setItem('keyif.auth', JSON.stringify({ state: { accessToken }, version: 0 })), token);
  return `Bearer ${token}`;
}

test('vendor retries unchanged shipment evidence with the original key and revision', async ({ page }) => {
  const bearer = await signIn(page, 'VENDOR_USER');
  const path = `/api/v1/vendor/commerce/orders/${orderId}`;
  const uploads: { tracking: boolean; originalRevision: boolean; key?: string; authorized: boolean }[] = [];
  let state = 'PAID_HELD';

  await page.route(apiRoute, async (route) => {
    const request = route.request();
    const requestPath = new URL(request.url()).pathname;
    if (requestPath.endsWith('/vendor/me')) return route.fulfill({ json: {
      id: vendorId, companyName: 'Fixture shop', status: 'APPROVED', memberRole: 'OWNER', commerceAvailable: true,
      locations: [], _count: { products: 0, inquiries: 0 }, entitlements: { plan: { name: 'Fixture', code: 'FIXTURE' } },
    } });
    if (requestPath === path) return route.fulfill({ json: {
      id: orderId, state, stateRevision: uploads.length ? 8 : 7, currency: 'TRY', createdAt: date,
      grossMinor: '1999', commissionMinor: '100', vendorNetMinor: '1899', lines: [],
    } });
    if (requestPath === `${path}/shipment` && request.method() === 'POST') {
      const body = request.postDataBuffer()!.toString('latin1');
      uploads.push({
        tracking: body.includes('name="trackingNumber"\r\n\r\nTRACK-204') && body.includes('name="photos"; filename="package.jpg"'),
        originalRevision: body.includes('name="revision"\r\n\r\n7\r\n'),
        key: request.headers()['idempotency-key'],
        authorized: request.headers().authorization === bearer && request.headers()['content-type']?.includes('multipart/form-data; boundary=') === true,
      });
      if (uploads.length === 1) return route.abort();
      state = 'SHIPPED';
      return route.fulfill({ status: 201, json: receipt });
    }
    if (requestPath === `${path}/shipment`) return route.fulfill({ json: receipt });
    return route.fulfill({ json: {} });
  });

  await page.goto(`/vendor/orders/${orderId}`);
  await page.getByLabel('Takip numarası').fill(receipt.trackingNumber);
  await page.getByLabel('Paket fotoğrafları').setInputFiles({ name: 'package.jpg', mimeType: 'image/jpeg', buffer: jpeg });
  await page.getByRole('button', { name: 'Gönderiyi kaydet' }).click();
  await expect(page.getByRole('alert')).toContainText('Gönderi kaydı doğrulanamadı');
  await page.getByRole('button', { name: 'Gönderiyi kaydet' }).click();
  await expect(page.getByText(receipt.trackingNumber, { exact: true })).toBeVisible();
  await expect(page.getByText('Kargoya verildi', { exact: false })).toBeVisible();
  expect(uploads).toEqual([
    { tracking: true, originalRevision: true, key: expect.stringMatching(/^[a-f0-9-]{36}$/), authorized: true },
    { tracking: true, originalRevision: true, key: uploads[0]?.key, authorized: true },
  ]);
});

test('buyer opens private photos only for the shipped order and releases the preview on close', async ({ page }) => {
  const bearer = await signIn(page, 'END_USER');
  const shipmentPath = `/api/v1/commerce/orders/${orderId}/shipment`;
  const checkoutPath = `/api/v1/commerce/checkouts/${checkoutId}`;
  const reads: string[] = [];
  await page.route(apiRoute, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === checkoutPath) return route.fulfill({ json: { id: checkoutId, orders: [
      { id: orderId, state: 'SHIPPED', subtotalMinor: '1999', lines: [{ id: 'chair', productName: 'Fixture chair', quantity: 1, subtotalMinor: '1999' }] },
      { id: siblingId, state: 'PAID_HELD', subtotalMinor: '2500', lines: [{ id: 'table', productName: 'Fixture table', quantity: 1, subtotalMinor: '2500' }] },
    ] } });
    if (path === `${checkoutPath}/payment/state`) return route.fulfill({ json: { state: 'HELD', canStart: false, canResume: false } });
    if (path.includes('/shipment')) {
      expect(request.headers().authorization).toBe(bearer);
      reads.push(path);
      if (path === shipmentPath) return route.fulfill({ json: receipt });
      if (path === `${shipmentPath}/photos/${photoId}`) return route.fulfill({ contentType: 'image/jpeg', body: jpeg });
    }
    return route.fulfill({ json: {} });
  });

  await page.goto(`/checkout/${checkoutId}`);
  const shipped = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Gönderi' }) });
  await expect(shipped).toContainText('Fixture chair');
  await expect(shipped).not.toContainText('Fixture table');
  expect(new Set(reads)).toEqual(new Set([shipmentPath]));
  await shipped.getByRole('button', { name: 'Gönderi fotoğraflarını göster' }).click();
  const preview = shipped.getByRole('img', { name: 'Gönderi fotoğrafı 1' });
  await expect.poll(() => preview.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(2);
  const url = await preview.getAttribute('src');
  expect(url).toMatch(/^blob:/);
  await shipped.getByRole('button', { name: 'Gönderi fotoğraflarını gizle' }).click();
  await expect(preview).toHaveCount(0);
  await expect.poll(() => page.evaluate((src) => fetch(src!).then(() => false, () => true), url)).toBe(true);
  expect(new Set(reads)).toEqual(new Set([shipmentPath, `${shipmentPath}/photos/${photoId}`]));
});

test('buyer explicitly confirms only the received order even when payment status is unavailable', async ({ page }) => {
  const bearer = await signIn(page, 'END_USER');
  const checkoutPath = `/api/v1/commerce/checkouts/${checkoutId}`;
  const confirmPath = `/api/v1/commerce/orders/${orderId}/confirm-delivery`;
  const confirmations: { path: string; auth: string | undefined; body: unknown }[] = [];
  let confirmed = false;
  await page.route(apiRoute, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === checkoutPath) return route.fulfill({ json: { id: checkoutId, orders: [
      { id: orderId, state: confirmed ? 'CONFIRMED' : 'SHIPPED', stateRevision: confirmed ? 4 : 2, canConfirmDelivery: !confirmed, subtotalMinor: '1999',
        lines: [{ id: 'chair', productName: 'Fixture chair', quantity: 1, subtotalMinor: '1999' }] },
      { id: siblingId, state: 'PAID_HELD', stateRevision: 1, canConfirmDelivery: false, subtotalMinor: '2500',
        lines: [{ id: 'table', productName: 'Fixture table', quantity: 1, subtotalMinor: '2500' }] },
    ] } });
    if (path === `${checkoutPath}/payment/state`) return route.fulfill({ status: 503, json: { code: 'UNAVAILABLE' } });
    if (path.endsWith('/confirm-delivery') && request.method() === 'POST') {
      confirmations.push({ path, auth: request.headers().authorization, body: request.postDataJSON() });
      confirmed = true;
      return route.abort();
    }
    if (path === `/api/v1/commerce/orders/${orderId}/shipment`) return route.fulfill({ json: receipt });
    return route.fulfill({ json: {} });
  });

  await page.goto(`/checkout/${checkoutId}`);
  await expect(page.getByText('Ödeme durumu şu anda yüklenemiyor.')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Teslim aldım' })).toHaveCount(1);
  const shipped = page.getByRole('listitem').filter({ has: page.getByRole('heading', { name: 'Gönderi' }) });
  await expect(shipped).toContainText('Fixture chair');
  await shipped.getByRole('button', { name: 'Teslim aldım' }).click();
  expect(confirmations).toHaveLength(0);
  await expect(shipped.getByText('Paketi teslim aldıysanız')).toBeVisible();
  await shipped.getByRole('button', { name: 'Vazgeç' }).click();
  await expect(shipped.getByRole('button', { name: 'Teslimatı onayla' })).toHaveCount(0);
  expect(confirmations).toHaveLength(0);

  await shipped.getByRole('button', { name: 'Teslim aldım' }).click();
  await shipped.getByRole('button', { name: 'Teslimatı onayla' }).click();
  await expect(shipped.getByText('Teslimat onaylandı', { exact: true })).toBeVisible();
  await expect(page.getByRole('button', { name: 'Teslim aldım' })).toHaveCount(0);
  await expect(page.getByText('Ödeme bekletiliyor', { exact: true })).toBeVisible();
  expect(confirmations).toEqual([{ path: confirmPath, auth: bearer, body: { revision: 2 } }]);
});

test('buyer opens a claim for the affected order and recovers the open case after a lost reply', async ({ page }) => {
  const bearer = await signIn(page, 'END_USER');
  const checkoutPath = `/api/v1/commerce/checkouts/${checkoutId}`;
  const claimPath = `/api/v1/commerce/orders/${orderId}/claims`;
  const submissions: { auth?: string; key?: string; body: unknown }[] = [];
  let opened = false;
  await page.route(apiRoute, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === checkoutPath) return route.fulfill({ json: { id: checkoutId, orders: [
      { id: orderId, state: opened ? 'DISPUTED' : 'CONFIRMED', stateRevision: opened ? 5 : 4, hasOpenClaim: opened,
        eligibleClaimKinds: opened ? [] : ['DAMAGE', 'WITHDRAWAL'], subtotalMinor: '1999',
        lines: [{ id: 'chair', productName: 'Fixture chair', quantity: 1, subtotalMinor: '1999' }] },
      { id: siblingId, state: 'REFUNDED', hasOpenClaim: false, eligibleClaimKinds: [], subtotalMinor: '2500',
        lines: [{ id: 'table', productName: 'Fixture table', quantity: 1, subtotalMinor: '2500' }] },
    ] } });
    if (path === `${checkoutPath}/payment/state`) return route.fulfill({ json: { state: 'HELD', canStart: false, canResume: false } });
    if (path === claimPath && request.method() === 'POST') {
      submissions.push({ auth: request.headers().authorization, key: request.headers()['idempotency-key'], body: request.postDataJSON() });
      opened = true;
      return route.abort();
    }
    if (path === `${claimPath}/open`) {
      expect(request.headers().authorization).toBe(bearer);
      return route.fulfill({ json: { id: photoId, orderId, kind: 'DAMAGE', openedRevision: 5, disputeRevision: 5, openedAt: date } });
    }
    if (path.endsWith('/shipment')) return route.fulfill({ status: 404, json: { code: 'NOT_FOUND' } });
    return route.fulfill({ json: {} });
  });

  await page.goto(`/checkout/${checkoutId}`);
  await expect(page.getByRole('button', { name: 'Sorun bildir' })).toHaveCount(1);
  await page.getByRole('button', { name: 'Sorun bildir' }).click();
  await expect(page.getByRole('button', { name: 'Talebi aç' })).toBeDisabled();
  await page.getByLabel('Talep nedeni').selectOption('DAMAGE');
  await page.getByRole('button', { name: 'Talebi aç' }).click();
  await expect(page.getByText('Açık talep · Hasarlı veya ayıplı ürün')).toBeVisible();
  await expect(page.getByRole('button', { name: 'Sorun bildir' })).toHaveCount(0);
  expect(submissions).toEqual([{ auth: bearer, key: expect.stringMatching(/^[a-f0-9-]{36}$/), body: { revision: 4, kind: 'DAMAGE' } }]);
});

test('opens private claim evidence on demand and uploads a photo to the correct case', async ({ page }) => {
  const bearer = await signIn(page, 'END_USER');
  const claimId = '12345678-1234-4123-8123-123456789017';
  const batchId = '12345678-1234-4123-8123-123456789018';
  const checkoutPath = `/api/v1/commerce/checkouts/${checkoutId}`;
  const claimPath = `/api/v1/commerce/orders/${orderId}/claims`;
  const path = `${claimPath}/${claimId}/evidence`;
  const batch = { id: batchId, side: 'BUYER', createdAt: date, photos: [{ id: photoId }] };
  const uploads: { key?: string; multipart: boolean }[] = [];
  const reads: string[] = [];
  let uploaded = false;
  await page.route(apiRoute, async (route) => {
    const request = route.request();
    const target = new URL(request.url()).pathname;
    if (target === checkoutPath) return route.fulfill({ json: { id: checkoutId, orders: [{
      id: orderId, state: 'DISPUTED', stateRevision: 5, hasOpenClaim: true, eligibleClaimKinds: [], subtotalMinor: '1999',
      lines: [{ id: 'chair', productName: 'Fixture chair', quantity: 1, subtotalMinor: '1999' }],
    }] } });
    if (target === `${checkoutPath}/payment/state`) return route.fulfill({ json: { state: 'HELD', canStart: false, canResume: false } });
    if (target === `${claimPath}/open`) return route.fulfill({ json: { id: claimId, orderId, kind: 'DAMAGE', openedAt: date } });
    if (target === path || target === `${path}/photos/${photoId}`) {
      expect(request.headers().authorization).toBe(bearer);
      if (request.method() === 'POST') {
        uploads.push({ key: request.headers()['idempotency-key'],
          multipart: request.postDataBuffer()!.toString('latin1').includes('name="photos"; filename="evidence.jpg"') });
        if (uploads.length === 1) return route.abort();
        uploaded = true;
        return route.fulfill({ status: 201, json: batch });
      }
      reads.push(target);
      if (target === path) return route.fulfill({ json: { claimId, canUpload: !uploaded, batches: uploaded ? [batch] : [] } });
      return route.fulfill({ contentType: 'image/jpeg', body: jpeg });
    }
    if (target.endsWith('/shipment')) return route.fulfill({ status: 404, json: { code: 'NOT_FOUND' } });
    return route.fulfill({ json: {} });
  });

  await page.goto(`/checkout/${checkoutId}`);
  const show = page.getByRole('button', { name: 'Kanıt fotoğraflarını göster' });
  await expect(show).toBeVisible();
  expect(reads).toEqual([]);
  await show.click();
  await page.getByLabel('Kanıt fotoğrafları', { exact: true }).setInputFiles({ name: 'evidence.jpg', mimeType: 'image/jpeg', buffer: jpeg });
  await page.getByRole('button', { name: 'Fotoğrafları yükle' }).click();
  await expect(page.getByText('Yükleme doğrulanamadı.', { exact: false })).toBeVisible();
  await page.getByRole('button', { name: 'Fotoğrafları yükle' }).click();
  const photo = page.getByRole('img', { name: 'Alıcının fotoğrafları · 1' });
  await expect.poll(() => photo.evaluate((image: HTMLImageElement) => image.naturalWidth)).toBe(2);
  expect(uploads).toEqual([
    { key: expect.stringMatching(/^[a-f0-9-]{36}$/), multipart: true },
    { key: uploads[0]?.key, multipart: true },
  ]);
  expect(new Set(reads)).toEqual(new Set([path, `${path}/photos/${photoId}`]));
  const url = await photo.getAttribute('src');
  expect(url).toMatch(/^blob:/);
  await page.getByRole('button', { name: 'Kanıt fotoğraflarını gizle' }).click();
  await expect(photo).toHaveCount(0);
  await expect.poll(() => page.evaluate((src) => fetch(src!).then(() => false, () => true), url)).toBe(true);
});

const inspectedClaim = '12345678-1234-4123-8123-123456789019';
const inspectionReceipt = { claimId: inspectedClaim, outcome: 'DAMAGED', recordedAt: date };

test('seller recovers writes after lost replies and sees the buyer’s decision on focus', async ({ page }) => {
  const bearer = await signIn(page, 'VENDOR_USER');
  const path = `/api/v1/vendor/commerce/orders/${orderId}`;
  const casePath = `${path}/claims/${inspectedClaim}`;
  const uploads: { key?: string; body: unknown }[] = [];
  const proposals: { key?: string; body: unknown }[] = [];
  const batch = { id: photoId, side: 'VENDOR', createdAt: date, photos: [{ id: photoId }] };
  let evidenceUploaded = false;
  let saved = false;
  let proposalSaved = false;
  let buyerDeclined = false;
  await page.route(apiRoute, async (route) => {
    const request = route.request();
    const target = new URL(request.url()).pathname;
    if (target.endsWith('/vendor/me')) return route.fulfill({ json: {
      id: vendorId, companyName: 'Fixture shop', status: 'APPROVED', memberRole: 'OWNER', commerceAvailable: true,
      locations: [], _count: { products: 0, inquiries: 0 }, entitlements: { plan: { name: 'Fixture', code: 'FIXTURE' } },
    } });
    if (target === path) return route.fulfill({ json: {
      id: orderId, state: 'DISPUTED', stateRevision: 5, currency: 'TRY', createdAt: date, hasOpenClaim: true,
      grossMinor: '1999', commissionMinor: '100', vendorNetMinor: '1899', lines: [],
    } });
    if (target === `${path}/claims/open`) return route.fulfill({ json: { id: inspectedClaim, orderId, kind: 'DAMAGE', openedAt: date } });
    if (target === `${casePath}/evidence`) {
      if (request.method() === 'POST') {
        evidenceUploaded = true;
        return route.fulfill({ status: 201, json: batch });
      }
      return route.fulfill({ json: { claimId: inspectedClaim, canUpload: !evidenceUploaded, batches: evidenceUploaded ? [batch] : [] } });
    }
    if (target === `${casePath}/evidence/photos/${photoId}`) return route.fulfill({ contentType: 'image/jpeg', body: jpeg });
    if (target === `${casePath}/inspection`) {
      expect(request.headers().authorization).toBe(bearer);
      if (request.method() === 'POST') {
        uploads.push({ key: request.headers()['idempotency-key'], body: request.postDataJSON() });
        saved = uploads.length === 2;
        return route.abort();
      }
      return route.fulfill({ json: { canRecord: evidenceUploaded && !saved, inspection: saved ? inspectionReceipt : null } });
    }
    if (target === `${casePath}/proposal`) {
      expect(request.headers().authorization).toBe(bearer);
      if (request.method() === 'POST') {
        proposals.push({ key: request.headers()['idempotency-key'], body: request.postDataJSON() });
        proposalSaved = proposals.length === 2;
        return route.abort();
      }
      return route.fulfill({ json: proposalSaved ? { canPropose: false, limitMinor: null, proposal: {
        claimId: inspectedClaim, kind: 'PARTIAL', amountMinor: '1250', limitMinor: '1999', currency: 'TRY', createdAt: date,
      }, response: buyerDeclined ? { claimId: inspectedClaim, decision: 'DECLINED', recordedAt: date } : null,
      canAccept: false, canDecline: false } : { proposal: null, canPropose: saved, limitMinor: '1999' } });
    }
    if (target.endsWith('/shipment')) return route.fulfill({ status: 404, json: { code: 'NOT_FOUND' } });
    return route.fulfill({ json: {} });
  });
  await page.goto(`/vendor/orders/${orderId}`);
  const submitInspection = page.getByRole('button', { name: 'İncelemeyi kaydet' });
  await page.getByRole('button', { name: 'Kanıt fotoğraflarını göster' }).click();
  await expect(submitInspection).toHaveCount(0);
  await page.getByLabel('Kanıt fotoğrafları', { exact: true }).setInputFiles({ name: 'inspection.jpg', mimeType: 'image/jpeg', buffer: jpeg });
  await page.getByRole('button', { name: 'Fotoğrafları yükle' }).click();
  await expect(submitInspection).toBeDisabled();
  await page.getByLabel('İnceleme sonucu').selectOption('DAMAGED');
  await expect(submitInspection).toBeDisabled();
  await page.getByLabel('İade edilen ürünü teslim aldım ve inceledim').check();
  await submitInspection.click();
  await expect(page.getByText('İnceleme kaydı doğrulanamadı.', { exact: false })).toBeVisible();
  await submitInspection.click();
  await expect(page.getByText('Satıcının kaydettiği sonuç · Hasar tespit edildi')).toBeVisible();
  await expect(submitInspection).toHaveCount(0);
  expect(uploads).toEqual([
    { key: expect.stringMatching(/^[a-f0-9-]{36}$/), body: { received: true, outcome: 'DAMAGED' } },
    { key: uploads[0]?.key, body: { received: true, outcome: 'DAMAGED' } },
  ]);
  const propose = page.getByRole('button', { name: 'İade teklifini kaydet' });
  await page.getByLabel('İade türü').selectOption('PARTIAL');
  await page.getByLabel('Teklif tutarı (TL)').fill('19,99');
  await expect(propose).toBeDisabled();
  await page.getByLabel('Teklif tutarı (TL)').fill('12,50');
  await propose.click();
  await expect(page.getByText('Teklif doğrulanamadı.', { exact: false })).toBeVisible();
  await propose.click();
  await expect(page.getByRole('region', { name: 'İade teklifi' })).toContainText('Teklif edildi · Kısmi iade · ₺12,50');
  expect(proposals).toEqual([
    { key: expect.stringMatching(/^[a-f0-9-]{36}$/), body: { kind: 'PARTIAL', amountMinor: '1250', limitMinor: '1999' } },
    { key: proposals[0]?.key, body: { kind: 'PARTIAL', amountMinor: '1250', limitMinor: '1999' } },
  ]);
  const guidance = page.getByRole('link', { name: 'Ticaret Bakanlığı rehberi' });
  await expect(guidance).toHaveCount(0);
  buyerDeclined = true;
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await expect(page.getByText('Alıcı teklifi reddetti.')).toBeVisible();
  await expect(guidance).toHaveAttribute('href', disputeGuidance);
  await expect(guidance).toHaveAttribute('referrerpolicy', 'no-referrer');
  await expect(page.getByRole('button', { name: 'Teklifi kabul et' })).toHaveCount(0);
  await expect(page.getByRole('button', { name: 'Teklifi reddet' })).toHaveCount(0);
});

test('buyer confirms exact refund terms and recovers the decision after a lost reply', async ({ page }) => {
  const bearer = await signIn(page, 'END_USER');
  const checkoutPath = `/api/v1/commerce/checkouts/${checkoutId}`;
  const claimPath = `/api/v1/commerce/orders/${orderId}/claims`;
  const casePath = `${claimPath}/${inspectedClaim}`;
  const shipmentPath = `/api/v1/commerce/orders/${orderId}/shipment`;
  const evidenceReads: string[] = [];
  const vendorPhoto = '12345678-1234-4123-8123-123456789021';
  const decisions: { key?: string; body: unknown }[] = [];
  let accepted = false;
  let shipmentPhotoAvailable = false;
  let accessRevoked = false;
  await page.route(apiRoute, async (route) => {
    const request = route.request();
    const target = new URL(request.url()).pathname;
    if (target === checkoutPath) return route.fulfill({ json: { id: checkoutId, orders: [{
      id: orderId, state: 'DISPUTED', stateRevision: 5, hasOpenClaim: true, eligibleClaimKinds: [], subtotalMinor: '1999',
      lines: [{ id: 'chair', productName: 'Fixture chair', quantity: 1, subtotalMinor: '1999' }],
    }] } });
    if (target === `${checkoutPath}/payment/state`) return route.fulfill({ json: { state: 'HELD', canStart: false, canResume: false } });
    if (target === `${claimPath}/open`) return route.fulfill({ json: { id: inspectedClaim, orderId, kind: 'DAMAGE', openedAt: date } });
    if (target === `${casePath}/inspection`) {
      expect(request.method()).toBe('GET');
      expect(request.headers().authorization).toBe(bearer);
      if (accessRevoked) return route.fulfill({ status: 403, json: { code: 'FORBIDDEN' } });
      return route.fulfill({ json: { canRecord: false, inspection: inspectionReceipt } });
    }
    if (target === `${casePath}/proposal`) {
      expect(request.method()).toBe('GET');
      expect(request.headers().authorization).toBe(bearer);
      return route.fulfill({ json: { canPropose: false, limitMinor: null, proposal: {
        claimId: inspectedClaim, kind: 'FULL', amountMinor: '1999', limitMinor: '1999', currency: 'TRY', createdAt: date,
      }, response: accepted ? { claimId: inspectedClaim, decision: 'ACCEPTED', recordedAt: date } : null,
      canAccept: !accepted, canDecline: !accepted } });
    }
    if (target === `${casePath}/proposal/response`) {
      expect(request.method()).toBe('POST');
      expect(request.headers().authorization).toBe(bearer);
      decisions.push({ key: request.headers()['idempotency-key'], body: request.postDataJSON() });
      accepted = decisions.length === 2;
      return route.abort();
    }
    if (target === shipmentPath) return route.fulfill({ json: receipt });
    if (target === `${casePath}/evidence`) {
      expect(request.headers().authorization).toBe(bearer);
      evidenceReads.push(target);
      return route.fulfill({ json: { claimId: inspectedClaim, canUpload: false, batches: [
        { id: photoId, side: 'BUYER', createdAt: date, photos: [{ id: photoId }] },
        { id: vendorPhoto, side: 'VENDOR', createdAt: date, photos: [{ id: vendorPhoto }] },
      ] } });
    }
    if (target === `${shipmentPath}/photos/${photoId}` || target === `${casePath}/evidence/photos/${photoId}` ||
      target === `${casePath}/evidence/photos/${vendorPhoto}`) {
      expect(request.headers().authorization).toBe(bearer);
      evidenceReads.push(target);
      if (target.startsWith(`${shipmentPath}/`) && !shipmentPhotoAvailable) return route.fulfill({ status: 502, json: { code: 'TEST_FAILURE' } });
      return route.fulfill({ contentType: 'image/jpeg', body: jpeg });
    }
    if (target.endsWith('/shipment')) return route.fulfill({ status: 404, json: { code: 'NOT_FOUND' } });
    return route.fulfill({ json: {} });
  });
  await page.goto(`/checkout/${checkoutId}`);
  const inspection = page.getByRole('region', { name: 'İade edilen ürünün incelemesi' });
  const inspectedOrder = page.getByRole('listitem').filter({ has: inspection });
  await expect(inspectedOrder).toContainText('Fixture chair');
  await expect(inspection).toContainText('Satıcının kaydettiği sonuç · Hasar tespit edildi');
  await expect(page.getByRole('button', { name: 'İncelemeyi kaydet' })).toHaveCount(0);
  const proposal = page.getByRole('region', { name: 'İade teklifi' });
  await expect(proposal).toContainText('Teklif edildi · Tam iade · ₺19,99');
  await proposal.getByRole('button', { name: 'Teklifi reddet' }).click();
  await expect(proposal.getByText('Talep açık kalacak.', { exact: false })).toBeVisible();
  await proposal.getByRole('button', { name: 'Geri dön', exact: true }).click();
  await proposal.getByRole('button', { name: 'Teklifi kabul et' }).click();
  await expect(proposal.getByText('Tam iade · ₺19,99 tutarındaki teklifi kabul ettiğini onayla.')).toBeVisible();
  expect(decisions).toEqual([]);
  const confirm = proposal.getByRole('button', { name: 'Kabulü onayla' });
  await confirm.click();
  await expect(page.getByText('Karar doğrulanamadı.', { exact: false })).toBeVisible();
  await confirm.click();
  await expect(page.getByText('Alıcı teklifi kabul etti. İade için ödeme doğrulaması bekleniyor.')).toBeVisible();
  await expect(confirm).toHaveCount(0);
  await expect(page.getByRole('link', { name: 'Ticaret Bakanlığı rehberi' })).toHaveCount(0);
  expect(decisions).toEqual([
    { key: expect.stringMatching(/^[a-f0-9-]{36}$/), body: { decision: 'ACCEPTED', kind: 'FULL', amountMinor: '1999' } },
    { key: decisions[0]?.key, body: { decision: 'ACCEPTED', kind: 'FULL', amountMinor: '1999' } },
  ]);
  expect(evidenceReads).toEqual([]);
  await page.getByRole('button', { name: 'Kanıt fotoğraflarını karşılaştır' }).click();
  const buyerGroup = page.getByRole('region', { name: 'Alıcının fotoğrafları' });
  const sellerGroup = page.getByRole('region', { name: 'Satıcının fotoğrafları' });
  const shipmentGroup = page.getByRole('region', { name: 'Gönderim öncesi' });
  await expect(buyerGroup.getByRole('img')).toBeVisible();
  await expect(sellerGroup.getByRole('img')).toBeVisible();
  const retry = shipmentGroup.getByRole('button', { name: 'Yeniden yükle' });
  await expect(retry).toBeVisible();
  shipmentPhotoAvailable = true;
  await retry.click();
  const shipmentPhoto = shipmentGroup.getByRole('img');
  await expect(shipmentPhoto).toBeVisible();
  const urls = await Promise.all([buyerGroup.getByRole('img'), sellerGroup.getByRole('img'), shipmentPhoto].map((locator) => locator.getAttribute('src')));
  await page.getByRole('button', { name: 'Kanıt karşılaştırmasını gizle' }).click();
  await expect(shipmentPhoto).toHaveCount(0);
  await expect.poll(() => page.evaluate((images) => Promise.all(images.map((src) => fetch(src!).then(() => true, () => false))), urls))
    .toEqual([false, false, false]);
  await page.getByRole('button', { name: 'Kanıt fotoğraflarını karşılaştır' }).click();
  await expect(shipmentPhoto).toBeVisible();
  accessRevoked = true;
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await expect(inspection).toHaveCount(0);
  await expect(shipmentPhoto).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'İade teklifi' })).toHaveCount(0);
});

test('buyer sees the verified full refund when the open case closes', async ({ page }) => {
  await signIn(page, 'END_USER');
  const checkoutPath = `/api/v1/commerce/checkouts/${checkoutId}`;
  const claimPath = `/api/v1/commerce/orders/${orderId}/claims`;
  let verified = false;
  await page.route(apiRoute, async (route) => {
    const target = new URL(route.request().url()).pathname;
    if (target === checkoutPath) return route.fulfill({ json: { id: checkoutId, orders: [{
      id: orderId, state: verified ? 'REFUNDED' : 'DISPUTED', stateRevision: verified ? 6 : 5,
      hasOpenClaim: !verified, eligibleClaimKinds: [], subtotalMinor: '1999', lines: [],
      verifiedClaimRefund: verified ? { claimId: inspectedClaim, amountMinor: '1999', disposition: 'FULL_CLOSED', kind: 'FULL', currency: 'TRY', verifiedAt: date } : null,
    }] } });
    if (target === `${checkoutPath}/payment/state`) return route.fulfill({ json: { state: 'HELD', canStart: false, canResume: false } });
    if (target === `${claimPath}/open`) return route.fulfill({ json: { id: inspectedClaim, orderId, kind: 'DAMAGE', openedAt: date } });
    if (target.endsWith('/shipment')) return route.fulfill({ status: 404, json: { code: 'NOT_FOUND' } });
    return route.fulfill({ json: {} });
  });
  await page.goto(`/checkout/${checkoutId}`);
  await expect(page.getByText('Açık talep · Hasarlı veya ayıplı ürün')).toBeVisible();
  verified = true;
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  const refund = page.getByRole('region', { name: 'Doğrulanan iade' });
  await expect(refund).toContainText('Tam iade doğrulandı · ₺19,99');
  await expect(refund).toContainText('Talep kapatıldı.');
  await expect(page.getByText('Açık talep · Hasarlı veya ayıplı ürün')).toHaveCount(0);
});

test('seller sees the verified partial amount and the original terms on the open case', async ({ page }) => {
  await signIn(page, 'VENDOR_USER');
  const orderPath = `/api/v1/vendor/commerce/orders/${orderId}`;
  const casePath = `${orderPath}/claims/${inspectedClaim}`;
  await page.route(apiRoute, async (route) => {
    const target = new URL(route.request().url()).pathname;
    if (target.endsWith('/vendor/me')) return route.fulfill({ json: {
      id: vendorId, companyName: 'Fixture shop', status: 'APPROVED', memberRole: 'OWNER', commerceAvailable: true,
      locations: [], _count: { products: 0, inquiries: 0 }, entitlements: { plan: { name: 'Fixture', code: 'FIXTURE' } },
    } });
    if (target === orderPath) return route.fulfill({ json: {
      id: orderId, state: 'DISPUTED', stateRevision: 5, currency: 'TRY', createdAt: date, hasOpenClaim: true,
      grossMinor: '1999', commissionMinor: '100', vendorNetMinor: '1899', lines: [],
      verifiedClaimRefund: { claimId: inspectedClaim, amountMinor: '1250', disposition: 'PARTIAL_REVIEW', kind: 'PARTIAL', currency: 'TRY', verifiedAt: date },
    } });
    if (target === `${orderPath}/claims/open`) return route.fulfill({ json: { id: inspectedClaim, orderId, kind: 'DAMAGE', openedAt: date } });
    if (target === `${casePath}/inspection`) return route.fulfill({ json: { canRecord: false, inspection: inspectionReceipt } });
    if (target === `${casePath}/proposal`) return route.fulfill({ json: { canPropose: false, limitMinor: null, canAccept: false, canDecline: false,
      proposal: { claimId: inspectedClaim, amountMinor: '1250', limitMinor: '1999', kind: 'PARTIAL', currency: 'TRY', createdAt: date },
      response: { claimId: inspectedClaim, decision: 'ACCEPTED', recordedAt: date },
    } });
    if (target.endsWith('/shipment')) return route.fulfill({ status: 404, json: { code: 'NOT_FOUND' } });
    return route.fulfill({ json: {} });
  });
  await page.goto(`/vendor/orders/${orderId}`);
  const outcome = page.getByRole('region', { name: 'Doğrulanan iade' });
  await expect(outcome).toContainText('Kısmi iade doğrulandı · ₺12,50');
  await expect(outcome).toContainText('Kalan ödeme için talep incelemede.');
  const proposal = page.getByRole('region', { name: 'İade teklifi' });
  await expect(proposal).toContainText('Teklif edildi · Kısmi iade · ₺12,50');
  await expect(proposal).toContainText('Alıcı teklifi kabul etti.');
  await expect(proposal).not.toContainText('ödeme doğrulaması bekleniyor');
});

test('buyer accepts the current made-to-order quote before checkout', async ({ page }) => {
  const bearer = await signIn(page, 'END_USER');
  const attempts: { auth?: string; body: unknown }[] = [];
  const original = 'a'.repeat(64);
  const updated = 'b'.repeat(64);
  let quoteToken = original;
  const line = {
    id: 'chair', productId: orderId, variantId: null, quantity: 1,
    quote: { productName: 'Fixture chair', variantName: null, subtotalMinor: '1999', fulfillmentMode: 'MADE_TO_ORDER' },
  };
  await page.route(apiRoute, async (route) => {
    const request = route.request();
    const path = new URL(request.url()).pathname;
    if (path === '/api/v1/commerce/cart') {
      return route.fulfill({ json: { revision: 4, currency: 'TRY', quoteToken, madeToOrderConsentVersion: 1, lines: [line] } });
    }
    if (path === '/api/v1/commerce/checkout-readiness') return route.fulfill({ json: { ready: true } });
    if (path === '/api/v1/commerce/checkouts' && request.method() === 'POST') {
      attempts.push({ auth: request.headers().authorization, body: request.postDataJSON() });
      if (quoteToken === original) {
        quoteToken = updated;
        return route.fulfill({ status: 409, json: { code: 'COMMERCE_QUOTE_CHANGED' } });
      }
      return route.fulfill({ json: { id: checkoutId } });
    }
    if (path === `/api/v1/commerce/checkouts/${checkoutId}`) {
      return route.fulfill({ json: { id: checkoutId, orders: [{
        id: orderId, state: 'CREATED', stateRevision: 0, subtotalMinor: '1999', lines: [{
          id: line.id, quantity: line.quantity, ...line.quote,
        }],
      }] } });
    }
    if (path.endsWith('/payment/state')) return route.fulfill({ json: { state: 'NOT_STARTED', canStart: false, canResume: false } });
    return route.fulfill({ json: {} });
  });

  await page.goto('/cart');
  await expect(page.getByText('Sipariş üzerine üretilir')).toBeVisible();
  const confirm = page.getByRole('checkbox', { name: /siparişim üzerine üretileceğini kabul ediyorum/ });
  const proceed = page.getByRole('button', { name: 'Ödemeye devam et' });
  await expect(confirm).not.toBeChecked();
  await expect(proceed).toBeDisabled();
  await confirm.check();
  await proceed.click();
  await expect(page.getByRole('alert')).toContainText('üretim bilgisi değişti');
  await expect(confirm).not.toBeChecked();
  await expect(proceed).toBeDisabled();
  await confirm.check();
  await proceed.click();
  await expect(page).toHaveURL(new RegExp(`/checkout/${checkoutId}$`));
  await expect(page.getByText('Sipariş üzerine üretilir')).toBeVisible();
  expect(attempts).toEqual([original, updated].map((quoteToken) => ({
    auth: bearer, body: { revision: 4, quoteToken, madeToOrderConsentVersion: 1 },
  })));
});

test('buyer sees official dispute guidance only for an accessible declined proposal', async ({ page }) => {
  await signIn(page, 'END_USER');
  const checkoutPath = `/api/v1/commerce/checkouts/${checkoutId}`;
  const claimPath = `/api/v1/commerce/orders/${orderId}/claims`;
  const casePath = `${claimPath}/${inspectedClaim}`;
  let denied = false;
  await page.route(apiRoute, async (route) => {
    const target = new URL(route.request().url()).pathname;
    if (target === checkoutPath) return route.fulfill({ json: { id: checkoutId, orders: [{
      id: orderId, state: 'DISPUTED', stateRevision: 5, hasOpenClaim: true, subtotalMinor: '1999', lines: [],
    }] } });
    if (target === `${checkoutPath}/payment/state`) return route.fulfill({ json: { state: 'HELD', canStart: false, canResume: false } });
    if (target === `${claimPath}/open`) return route.fulfill({ json: { id: inspectedClaim, orderId, kind: 'DAMAGE', openedAt: date } });
    if (target === `${casePath}/inspection`) return route.fulfill({ json: { canRecord: false, inspection: inspectionReceipt } });
    if (target === `${casePath}/proposal`) return denied
      ? route.fulfill({ status: 403, json: { code: 'FORBIDDEN' } })
      : route.fulfill({ json: { canPropose: false, proposal: {
        claimId: inspectedClaim, kind: 'FULL', amountMinor: '1999', limitMinor: '1999', currency: 'TRY', createdAt: date,
      }, response: { claimId: inspectedClaim, decision: 'DECLINED', recordedAt: date }, canAccept: false, canDecline: false } });
    return route.fulfill({ json: {} });
  });
  await page.goto(`/checkout/${checkoutId}`);
  const guidance = page.getByRole('link', { name: 'Ticaret Bakanlığı rehberi' });
  await expect(guidance).toHaveAttribute('href', disputeGuidance);
  await expect(guidance).toHaveAttribute('target', '_blank');
  await expect(guidance).toHaveAttribute('rel', 'noopener noreferrer');
  denied = true;
  await page.evaluate(() => window.dispatchEvent(new Event('visibilitychange')));
  await expect(guidance).toHaveCount(0);
});
