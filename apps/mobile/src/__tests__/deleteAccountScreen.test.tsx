import { ApiError } from '@keyif/api-client';
import AsyncStorage from '@react-native-async-storage/async-storage';
import { fireEvent, render, waitFor } from '@testing-library/react-native';
import { router } from 'expo-router';
import { SafeAreaProvider } from 'react-native-safe-area-context';
import { deleteAccount } from '../account/account.api';
import DeleteAccountSettings from '../app/settings/delete-account';
import { useSession } from '../auth/session';
import { clearDetectorModel } from '../capture/detectorState';
import { deleteObjectCrops } from '../capture/objectCrops';
import { purgeHomeCaptures } from '../capture/homeCaptureControl';
import { deleteRoomScans } from '../capture/rawScans';
import { deleteProductDepthRecordings } from '../objectCapture/depthCapture';
import { resumeIntentsKey } from '../capture/resumeIntents';
import i18n from '../i18n';

jest.mock('expo-router', () => ({ router: { replace: jest.fn(), back: jest.fn(), canGoBack: jest.fn(() => false) } }));
jest.mock('../account/account.api', () => ({ deleteAccount: jest.fn() }));
jest.mock('../capture/rawScans', () => ({ deleteRoomScans: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../capture/homeCaptureControl', () => ({ purgeHomeCaptures: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../objectCapture/depthCapture', () => ({ deleteProductDepthRecordings: jest.fn().mockResolvedValue(true) }));
jest.mock('../capture/objectCrops', () => ({ deleteObjectCrops: jest.fn().mockResolvedValue(undefined) }));
jest.mock('../capture/detectorState', () => ({ clearDetectorModel: jest.fn().mockResolvedValue(undefined) }));

const logout = jest.fn().mockResolvedValue(undefined);
const renderScreen = () => render(
  <SafeAreaProvider initialMetrics={{ frame: { x: 0, y: 0, width: 390, height: 844 }, insets: { top: 0, right: 0, bottom: 0, left: 0 } }}>
    <DeleteAccountSettings />
  </SafeAreaProvider>,
);

beforeEach(async () => {
  jest.clearAllMocks();
  await AsyncStorage.removeItem('confirmedWipe');
  await i18n.changeLanguage('tr');
  useSession.setState({ status: 'authenticated', principal: { id: 'user-1', email: 'a@b.c', role: 'END_USER' }, logout } as never);
});

it('needs a password and a confirmation, then deletes on the server before it wipes the phone and signs out', async () => {
  const calls: string[] = [];
  (deleteAccount as jest.Mock).mockImplementation(async () => { calls.push('api'); return { status: 'scheduled', hardDeleteAt: '2026-12-10T00:00:00.000Z', purge: 'done' }; });
  (deleteRoomScans as jest.Mock).mockImplementation(async () => { calls.push('scans'); });
  (purgeHomeCaptures as jest.Mock).mockImplementation(async () => { calls.push(`home scans:${await AsyncStorage.getItem('confirmedWipe')}`); });
  (deleteObjectCrops as jest.Mock).mockImplementation(async () => { calls.push('crops'); });
  (clearDetectorModel as jest.Mock).mockImplementation(async () => { calls.push('model'); });
  logout.mockImplementation(async () => { calls.push('logout'); });
  const screen = await renderScreen();

  expect(screen.getByText(i18n.t('settings.delete.intro'))).toBeTruthy();
  expect(screen.getByTestId('delete-submit').props.accessibilityState?.disabled).toBe(true);
  await fireEvent.changeText(screen.getByTestId('delete-password'), 'secret-pass');
  await fireEvent.press(screen.getByTestId('delete-submit'));
  expect(deleteAccount).not.toHaveBeenCalled(); // the confirmation sheet comes first
  expect(screen.getByText(i18n.t('settings.delete.confirm'))).toBeTruthy();
  await fireEvent.press(screen.getByTestId('delete-confirm'));

  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/'));
  expect(deleteAccount).toHaveBeenCalledWith('secret-pass');
  expect(calls).toEqual(['api', 'home scans:["user-1"]', 'scans', 'crops', 'model', 'logout']); // written down before the wipe
  expect(await AsyncStorage.getItem('confirmedWipe')).toBeNull(); // and off the list once the wipe ran
  expect(deleteRoomScans).toHaveBeenCalledWith('user-1'); // every scan of the account: no cut-off date
  expect(purgeHomeCaptures).toHaveBeenCalledWith('user-1');
  expect(deleteProductDepthRecordings).toHaveBeenCalledWith('user-1');
});

it('a part that cannot be deleted does not stop the others, the sign-out or the message', async () => {
  (deleteAccount as jest.Mock).mockResolvedValue({ status: 'scheduled', hardDeleteAt: '2026-12-10T00:00:00.000Z', purge: 'done' });
  (purgeHomeCaptures as jest.Mock).mockRejectedValueOnce(new Error('locked'));
  (deleteRoomScans as jest.Mock).mockRejectedValueOnce(new Error('locked'));
  const intents = resumeIntentsKey('user-1');
  await AsyncStorage.setItem(intents, '{"s":{"homeId":"h","at":1}}');
  const screen = await renderScreen();
  await fireEvent.changeText(screen.getByTestId('delete-password'), 'secret-pass');
  await fireEvent.press(screen.getByTestId('delete-submit'));
  await fireEvent.press(screen.getByTestId('delete-confirm'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/'));
  expect(deleteObjectCrops).toHaveBeenCalledWith('user-1');
  expect(clearDetectorModel).toHaveBeenCalled();
  expect(await AsyncStorage.getItem(intents)).toBeNull(); // which home a pending scan belonged to
  expect(await AsyncStorage.getItem('confirmedWipe')).toBe('["user-1"]'); // tried again at the next start
  expect(logout).toHaveBeenCalled();
});

it('a wrong password shows the message and wipes nothing', async () => {
  (deleteAccount as jest.Mock).mockRejectedValue(new ApiError(400, 'PASSWORD_INCORRECT', 'Password is incorrect.'));
  const screen = await renderScreen();
  await fireEvent.changeText(screen.getByTestId('delete-password'), 'nope');
  await fireEvent.press(screen.getByTestId('delete-submit'));
  await fireEvent.press(screen.getByTestId('delete-confirm'));
  await waitFor(() => expect(screen.getByText(i18n.t('settings.delete.wrongPassword'))).toBeTruthy());
  expect(deleteRoomScans).not.toHaveBeenCalled();
  expect(purgeHomeCaptures).not.toHaveBeenCalled();
  expect(deleteObjectCrops).not.toHaveBeenCalled();
  expect(clearDetectorModel).not.toHaveBeenCalled();
  expect(logout).not.toHaveBeenCalled();
  expect(router.replace).not.toHaveBeenCalled();
  expect(await AsyncStorage.getItem('confirmedWipe')).toBeNull();
});

it('an answer that never arrived wipes nothing: the next refresh of the session decides (pendingWipeSession.test.ts)', async () => {
  (deleteAccount as jest.Mock).mockRejectedValue(new ApiError(0, 'NETWORK_ERROR', 'offline'));
  const screen = await renderScreen();
  await fireEvent.changeText(screen.getByTestId('delete-password'), 'secret-pass');
  await fireEvent.press(screen.getByTestId('delete-submit'));
  await fireEvent.press(screen.getByTestId('delete-confirm'));
  await waitFor(() => expect(screen.getByText(i18n.t('common.error'))).toBeTruthy());
  expect(await AsyncStorage.getItem('confirmedWipe')).toBeNull();
  expect(deleteRoomScans).not.toHaveBeenCalled();
  expect(purgeHomeCaptures).not.toHaveBeenCalled();
});

it('a second try after a lost answer ends like the first: the account is already gone', async () => {
  (deleteAccount as jest.Mock).mockRejectedValue(new ApiError(401, 'ACCOUNT_DELETED', 'This account was deleted.'));
  const screen = await renderScreen();
  await fireEvent.changeText(screen.getByTestId('delete-password'), 'secret-pass');
  await fireEvent.press(screen.getByTestId('delete-submit'));
  await fireEvent.press(screen.getByTestId('delete-confirm'));
  await waitFor(() => expect(router.replace).toHaveBeenCalledWith('/'));
  expect(purgeHomeCaptures).toHaveBeenCalledWith('user-1');
});

it('speaks English too', async () => {
  await i18n.changeLanguage('en');
  const screen = await renderScreen();
  expect(screen.getByText('If you delete your account', { exact: false })).toBeTruthy();
  expect(screen.getByText(i18n.t('settings.delete.submit'))).toBeTruthy();
});
