import { markMobileOnboardingSeen } from '../rooms/rooms.api';
import { client } from '../api/client';
import { queryClient } from '../api/queryClient';

jest.mock('../api/client', () => ({ client: { PATCH: jest.fn() } }));
jest.mock('../api/queryClient', () => ({ queryClient: { setQueryData: jest.fn() } }));

test('skip or route choice persists only the mobile onboarding flag', async () => {
  (client.PATCH as jest.Mock).mockResolvedValue({ data: undefined, response: { ok: true, status: 204 } });
  await markMobileOnboardingSeen();
  expect(client.PATCH).toHaveBeenCalledWith('/api/v1/users/me/onboarding', { body: { seen: true, client: 'mobile' } });
  expect(queryClient.setQueryData).toHaveBeenCalledWith(['me'], expect.any(Function));
  const update = (queryClient.setQueryData as jest.Mock).mock.calls[0]![1] as (me: Record<string, unknown>) => Record<string, unknown>;
  expect(update({ onboardingSeen: false, onboardingSeenMobile: false })).toEqual({ onboardingSeen: false, onboardingSeenMobile: true });
});
