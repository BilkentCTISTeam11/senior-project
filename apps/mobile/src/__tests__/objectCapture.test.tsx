import { act, renderHook } from '@testing-library/react-native';
import { Platform } from 'react-native';
import i18n from '../i18n';
import en from '../i18n/locales/en.json';
import tr from '../i18n/locales/tr.json';
import {
  cancelReconstruction, discardObjectCapture, getObjectCaptureSupport, listObjectCaptures,
  objectCaptureErrorMessage, objectCaptureLabelKeys, objectCaptureLabels, reconstructObject,
  startObjectCapture, useObjectReconstructionProgress, type ObjectReconstructionProgress,
} from '../objectCapture/objectCapture';
import * as capture from '../objectCapture/objectCapture';

jest.mock('expo', () => ({ requireOptionalNativeModule: jest.fn() }));
const { requireOptionalNativeModule } = jest.requireMock('expo') as { requireOptionalNativeModule: jest.Mock };
const native = {
  getObjectCaptureSupport: jest.fn(), startObjectCapture: jest.fn(), reconstructObject: jest.fn(),
  cancelReconstruction: jest.fn(), discardObjectCapture: jest.fn(), listObjectCaptures: jest.fn(), addListener: jest.fn(),
};
const meta = { productId: 'product', productName: 'Chair', vendorId: 'vendor' };
const id = '00000000-0000-0000-0000-000000000001';
const originalOS = Platform.OS;
function platform(os: string) { Object.defineProperty(Platform, 'OS', { configurable: true, value: os }); }
beforeEach(async () => {
  jest.resetAllMocks(); platform('ios'); requireOptionalNativeModule.mockReturnValue(native);
  native.getObjectCaptureSupport.mockReturnValue('supported');
  await i18n.changeLanguage('en');
});
afterEach(() => platform(originalOS));

it.each(['android', 'web'])('falls back on %s without loading the native module or subscribing', async (os) => {
  platform(os);
  expect(getObjectCaptureSupport()).toBe('unsupported');
  for (const call of [() => startObjectCapture(meta), () => reconstructObject(id), () => cancelReconstruction(id),
    () => discardObjectCapture(id), listObjectCaptures]) {
    await expect(call()).rejects.toMatchObject({ code: 'UNSUPPORTED', message: en.objectCapture.errors.unsupported });
  }
  const hook = await renderHook(() => useObjectReconstructionProgress(id));
  expect(hook.result.current).toBe(0);
  await hook.unmount();
  expect(requireOptionalNativeModule).not.toHaveBeenCalled();
});
it.each(['getObjectCaptureSupport', 'startObjectCapture', 'reconstructObject', 'cancelReconstruction',
  'discardObjectCapture', 'listObjectCaptures', 'addListener'])('falls back when an older dev client lacks %s', async (key) => {
  requireOptionalNativeModule.mockReturnValue({ ...native, [key]: undefined });
  expect(getObjectCaptureSupport()).toBe('unsupported');
  await expect(startObjectCapture(meta)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
});
it('handles an absent module, native support failures and the simulator unsupported response', async () => {
  requireOptionalNativeModule.mockReturnValue(null);
  expect(getObjectCaptureSupport()).toBe('unsupported');
  requireOptionalNativeModule.mockReturnValue(native);
  native.getObjectCaptureSupport.mockImplementationOnce(() => { throw new Error('old bridge'); });
  expect(getObjectCaptureSupport()).toBe('unsupported');
  native.getObjectCaptureSupport.mockReturnValue('unsupported');
  native.startObjectCapture.mockRejectedValue({ code: 'UNSUPPORTED' });
  expect(getObjectCaptureSupport()).toBe('unsupported');
  await expect(startObjectCapture(meta)).rejects.toMatchObject({ code: 'UNSUPPORTED' });
});
it('passes labels and metadata, IDs and typed results through the wrapper', async () => {
  const capture = { captureId: id, imageCount: 70 };
  const model = { uri: 'file:///container/object-capture/model.usdz', bytes: 2048 };
  const saved = { ...capture, ...meta, meta, createdAt: '2026-10-09T10:00:00Z', hasModel: true, bytes: 2100 };
  native.startObjectCapture.mockResolvedValue(capture);
  native.reconstructObject.mockResolvedValue(model);
  native.listObjectCaptures.mockResolvedValue([saved]);
  expect(getObjectCaptureSupport()).toBe('supported');
  expect(await startObjectCapture(meta)).toEqual(capture);
  expect(native.startObjectCapture).toHaveBeenCalledWith(objectCaptureLabels(), { ...meta, minShots: '20' });
  expect(await reconstructObject(id)).toEqual(model);
  expect(native.reconstructObject).toHaveBeenCalledWith(id);
  await cancelReconstruction(id); expect(native.cancelReconstruction).toHaveBeenCalledWith(id);
  await discardObjectCapture(id); expect(native.discardObjectCapture).toHaveBeenCalledWith(id);
  expect(await listObjectCaptures()).toEqual([saved]);
});
it.each([
  ['UNSUPPORTED', 'unsupported'], ['CAMERA_DENIED', 'cameraDenied'], ['STORAGE_FULL', 'storageFull'],
  ['CANCELLED', 'cancelled'], ['INTERRUPTED', 'interrupted'], ['BUSY', 'busy'],
  ['CAPTURE_FAILED', 'captureFailed'], ['NOT_FOUND', 'notFound'], ['RECONSTRUCTION_FAILED', 'reconstructionFailed'],
] as const)('maps %s in both locales and preserves its code on rejection', async (code, key) => {
  for (const [language, resource] of [['en', en], ['tr', tr]] as const) {
    await i18n.changeLanguage(language);
    expect(objectCaptureErrorMessage({ code })).toBe(resource.objectCapture.errors[key]);
    native.reconstructObject.mockRejectedValue({ code });
    await expect(reconstructObject(id)).rejects.toMatchObject({ code, message: resource.objectCapture.errors[key] });
  }
});
it('uses a translated fallback for unknown failures', async () => {
  expect(objectCaptureErrorMessage(null)).toBe(en.objectCapture.errors.captureFailed);
  expect(objectCaptureErrorMessage({ code: 'OTHER' })).toBe(en.objectCapture.errors.captureFailed);
  native.listObjectCaptures.mockRejectedValue(new Error('internal detail'));
  await expect(listObjectCaptures()).rejects.toMatchObject({ code: 'CAPTURE_FAILED', message: en.objectCapture.errors.captureFailed });
});
it('builds every native label in both locales, with no fallback keys or omissions', async () => {
  for (const [language, resource] of [['en', en], ['tr', tr]] as const) {
    await i18n.changeLanguage(language);
    expect([...objectCaptureLabelKeys].sort()).toEqual(Object.keys(resource.objectCapture.native).sort());
    expect(objectCaptureLabels()).toEqual(resource.objectCapture.native);
    expect(Object.values(objectCaptureLabels()).every((value) => value.length > 0)).toBe(true);
  }
});
it('subscribes, filters and clamps progress, then removes listeners on id change and unmount', async () => {
  const listeners: Array<(event: ObjectReconstructionProgress) => void> = [];
  const removals: jest.Mock[] = [];
  native.addListener.mockImplementation((_event, listener: (event: ObjectReconstructionProgress) => void) => {
    listeners.push(listener); const remove = jest.fn(); removals.push(remove); return { remove };
  });
  const hook = await renderHook<number, { captureId: string }>(({ captureId }) => useObjectReconstructionProgress(captureId), { initialProps: { captureId: id } });
  expect(native.addListener).toHaveBeenCalledWith('onObjectReconstructionProgress', expect.any(Function));
  await act(() => listeners[0]!({ captureId: 'other', fraction: 0.6 }));
  expect(hook.result.current).toBe(0);
  await act(() => listeners[0]!({ captureId: id.toUpperCase(), fraction: 0.6 }));
  expect(hook.result.current).toBe(0.6);
  await act(() => listeners[0]!({ captureId: id, fraction: NaN }));
  expect(hook.result.current).toBe(0.6);
  await act(() => listeners[0]!({ captureId: id, fraction: 1.2 }));
  expect(hook.result.current).toBe(1);
  await hook.rerender({ captureId: 'next' });
  expect(removals[0]).toHaveBeenCalledTimes(1); expect(hook.result.current).toBe(0);
  await act(() => listeners[0]!({ captureId: id, fraction: 0.7 }));
  expect(hook.result.current).toBe(0);
  await act(() => listeners[1]!({ captureId: 'next', fraction: -0.5 }));
  expect(hook.result.current).toBe(0);
  await hook.rerender({ captureId: id });
  expect(hook.result.current).toBe(0); expect(removals[1]).toHaveBeenCalledTimes(1);
  await hook.unmount(); expect(removals[2]).toHaveBeenCalledTimes(1);
});
it('does not subscribe without a capture or with a missing event API', async () => {
  const hook = await renderHook(() => useObjectReconstructionProgress(null));
  expect(native.addListener).not.toHaveBeenCalled(); await hook.unmount();
  requireOptionalNativeModule.mockReturnValue({ ...native, addListener: undefined });
  const old = await renderHook(() => useObjectReconstructionProgress(id));
  expect(old.result.current).toBe(0); await old.unmount(); expect(native.addListener).not.toHaveBeenCalled();
});

// OC-06 bridge contract: the evidence functions are never part of "supported"; each is checked where it is used.
it('keeps Object Capture supported with a dev client that lacks the evidence functions, and falls back without frames', async () => {
  expect(getObjectCaptureSupport()).toBe('supported');
  native.reconstructObject.mockResolvedValue({ uri: 'file:///model.usdz', bytes: 5 });
  await expect(capture.reconstructObjectWithEvidence('capture', { userId: 'user', consentVersion: 2, grantedAt: '2026-11-14T09:00:00.000Z' })).resolves.toEqual({ uri: 'file:///model.usdz', bytes: 5 });
  expect(native.reconstructObject).toHaveBeenCalledWith('capture');
  await expect(capture.trimObjectCaptureToEvidence('capture')).resolves.toBeUndefined();
  await expect(capture.removeObjectCaptureEvidence('capture')).resolves.toBeUndefined();
});

it('asks the newer native module for frames with the consenting user, the consent version and the grant date as strings', async () => {
  const withEvidence = { ...native, reconstructObjectWithEvidence: jest.fn(), trimObjectCaptureToEvidence: jest.fn(), removeObjectCaptureEvidence: jest.fn() };
  requireOptionalNativeModule.mockReturnValue(withEvidence);
  const result = { uri: 'file:///model.usdz', bytes: 5, evidence: [{ uri: 'file:///Evidence/00.jpg', bytes: 9 }], evidenceUserId: 'user', evidenceConsentVersion: '2' };
  withEvidence.reconstructObjectWithEvidence.mockResolvedValue(result);
  await expect(capture.reconstructObjectWithEvidence('capture', { userId: 'user', consentVersion: 2, grantedAt: '2026-11-14T09:00:00.000Z' })).resolves.toEqual(result);
  expect(withEvidence.reconstructObjectWithEvidence).toHaveBeenCalledWith('capture', { userId: 'user', consentVersion: '2', grantedAt: '2026-11-14T09:00:00.000Z' });
  expect(native.reconstructObject).not.toHaveBeenCalled();
  await capture.trimObjectCaptureToEvidence('capture'); expect(withEvidence.trimObjectCaptureToEvidence).toHaveBeenCalledWith('capture');
  await capture.removeObjectCaptureEvidence('capture'); expect(withEvidence.removeObjectCaptureEvidence).toHaveBeenCalledWith('capture');
});

it('lists without folder sizes through the newer native function, and through the full list with an older dev client', async () => {
  native.listObjectCaptures.mockResolvedValue([{ captureId: id, bytes: 9 }]);
  await expect(capture.listObjectCapturesBrief()).resolves.toEqual([{ captureId: id, bytes: 9 }]);
  const brief = { ...native, listObjectCapturesBrief: jest.fn().mockResolvedValue([{ captureId: id, bytes: 0 }]) };
  requireOptionalNativeModule.mockReturnValue(brief);
  native.listObjectCaptures.mockClear();
  await expect(capture.listObjectCapturesBrief()).resolves.toEqual([{ captureId: id, bytes: 0 }]);
  expect(native.listObjectCaptures).not.toHaveBeenCalled();
  expect(getObjectCaptureSupport()).toBe('supported');
});
