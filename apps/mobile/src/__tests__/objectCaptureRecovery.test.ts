import AsyncStorage from '@react-native-async-storage/async-storage';
import { client } from '../api/client';
import { findSentScanAsset } from '../objectCapture/products.api';
import { discardObjectCapture } from '../objectCapture/objectCapture';
import { discardSavedCapture, readUploadReceipt, rememberUpload } from '../objectCapture/uploadReceipts';

jest.mock('../api/client', () => ({ client: { GET: jest.fn() } }));
jest.mock('../objectCapture/objectCapture', () => ({ discardObjectCapture: jest.fn() }));
const productId = '00000000-0000-4000-8000-000000000002';
const captureId = '00000000-0000-4000-8000-000000000001';
const receipt = { assetId: '00000000-0000-4000-8000-000000000003', productId };
beforeEach(async () => {
  jest.clearAllMocks(); await AsyncStorage.clear();
  jest.mocked(discardObjectCapture).mockResolvedValue(undefined);
});

it('checks all versions for a new matching raw file size, ignoring older and differently sized assets', async () => {
  const matching = { id: receipt.assetId, status: 'ADMIN_REVIEW', fileSize: 1234, createdAt: '2026-10-09T12:00:01Z' };
  jest.mocked(client.GET).mockResolvedValue({ response: { ok: true }, data: { assets: [
    { ...matching, id: 'wrong-size', fileSize: 4321, createdAt: '2026-10-09T12:00:02Z' },
    { ...matching, id: 'old', createdAt: '2026-10-09T11:59:59Z' }, matching,
  ] } } as never);
  expect(await findSentScanAsset(productId, 1234, Date.parse('2026-10-09T12:00:00Z'))).toEqual(matching);
  expect(client.GET).toHaveBeenCalledWith('/api/v1/vendor/products/{productId}/assets', { params: { path: { productId } } });
});
it('returns no match for older, invalid-date or different-size versions', async () => {
  jest.mocked(client.GET).mockResolvedValue({ response: { ok: true }, data: { assets: [
    { fileSize: 1234, createdAt: '2026-10-09T11:59:59Z' },
    { fileSize: 1234, createdAt: 'invalid' }, { fileSize: 4321, createdAt: '2026-10-09T12:00:01Z' },
  ] } } as never);
  expect(await findSentScanAsset(productId, 1234, Date.parse('2026-10-09T12:00:00Z'))).toBeNull();
});
it('keeps API failures distinct from a successful no-match check', async () => {
  jest.mocked(client.GET).mockRejectedValue(new Error('offline'));
  await expect(findSentScanAsset(productId, 1234, Date.now())).rejects.toThrow('offline');
});
it('persists the receipt before cleanup, keeps it on failure, and clears it only after successful discard', async () => {
  await rememberUpload(captureId, receipt);
  expect(JSON.parse((await AsyncStorage.getItem(`keyif.object-capture.uploaded.${captureId}`))!)).toEqual(receipt);
  jest.mocked(discardObjectCapture).mockRejectedValueOnce(new Error('BUSY'));
  await expect(discardSavedCapture(captureId, receipt)).rejects.toThrow('BUSY');
  expect(await readUploadReceipt(captureId)).toEqual(receipt);
  await discardSavedCapture(captureId, receipt);
  expect(await readUploadReceipt(captureId)).toBeNull();
});
it('fails closed on an unreadable receipt instead of offering another upload', async () => {
  await AsyncStorage.setItem(`keyif.object-capture.uploaded.${captureId}`, '{broken');
  await expect(readUploadReceipt(captureId)).rejects.toThrow();
  expect(discardObjectCapture).not.toHaveBeenCalled();
});
