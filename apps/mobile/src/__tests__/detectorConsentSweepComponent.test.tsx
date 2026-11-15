import { render } from '@testing-library/react-native';
import { AppState } from 'react-native';
import { useMe } from '../api/client';
import { useSession } from '../auth/session';
import { DetectorConsentSweep } from '../capture/DetectorConsentSweep';
import { purgeCropsWithoutConsent, sweepDetectorData } from '../capture/detectorConsentPurge';

jest.mock('../api/client', () => ({ useMe: jest.fn() }));
jest.mock('../capture/detectorConsentPurge', () => ({ sweepDetectorData: jest.fn().mockResolvedValue(undefined), purgeCropsWithoutConsent: jest.fn().mockResolvedValue(undefined) }));

beforeEach(() => {
  jest.clearAllMocks();
  useSession.setState({ status: 'authenticated', principal: { id: 'owner', role: 'END_USER', email: 'o@test.local' } });
});

it('sweeps for the signed-in owner when /me belongs to that owner', async () => {
  (useMe as jest.Mock).mockReturnValue({ data: { id: 'owner', consents: [] } });
  await render(<DetectorConsentSweep />);
  expect(sweepDetectorData).toHaveBeenCalledWith({ id: 'owner', consents: [] }, 'owner');
});

it('never sweeps with the /me of another account (a stale cache across an account switch)', async () => {
  (useMe as jest.Mock).mockReturnValue({ data: { id: 'someone-else', consents: [] } });
  await render(<DetectorConsentSweep />);
  expect(sweepDetectorData).not.toHaveBeenCalled();
});

it('repeats the crop clean-up whenever the app returns to the foreground', async () => {
  (useMe as jest.Mock).mockReturnValue({ data: undefined });
  let listener: ((state: string) => void) | undefined;
  jest.spyOn(AppState, 'addEventListener').mockImplementation(((_type: string, handler: (state: string) => void) => { listener = handler; return { remove: jest.fn() }; }) as never);
  await render(<DetectorConsentSweep />);
  listener?.('background');
  expect(purgeCropsWithoutConsent).not.toHaveBeenCalled();
  listener?.('active');
  expect(purgeCropsWithoutConsent).toHaveBeenCalledWith('owner');
});
