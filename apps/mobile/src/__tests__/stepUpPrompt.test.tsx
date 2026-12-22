import { act, fireEvent, render, renderHook, waitFor } from '@testing-library/react-native';
import i18n from '../i18n';
import { StepUpPrompt, useStepUpPrompt } from '../panel/StepUpPrompt';

const mockPost = jest.fn();
jest.mock('../api/client', () => ({ client: { POST: (...args: unknown[]) => mockPost(...args) } }));

const ok = () => ({ data: { freshUntil: 'x', windowSeconds: 300 }, response: { ok: true, status: 200 } });
const refused = (code: string) => ({ error: { statusCode: 403, code, message: 'm' }, response: { ok: false, status: 403 } });

beforeEach(async () => {
  mockPost.mockReset();
  await i18n.changeLanguage('en');
});

it('sends the code to POST /auth/step-up and reports success', async () => {
  mockPost.mockResolvedValue(ok());
  const onDone = jest.fn();
  const screen = await render(<StepUpPrompt method="totp" onDone={onDone} />);
  await fireEvent.changeText(screen.getByTestId('step-up-input'), ' 123456 ');
  await fireEvent.press(screen.getByTestId('step-up-confirm'));
  await waitFor(() => expect(onDone).toHaveBeenCalledWith(true));
  expect(mockPost).toHaveBeenCalledWith('/api/v1/auth/step-up', { body: { code: '123456' } });
});

it('a wrong password stays in the prompt with its message; cancel reports false', async () => {
  mockPost.mockResolvedValue(refused('STEP_UP_PASSWORD_INVALID'));
  const onDone = jest.fn();
  const screen = await render(<StepUpPrompt method="password" onDone={onDone} />);
  await fireEvent.changeText(screen.getByTestId('step-up-input'), 'not-it');
  await fireEvent.press(screen.getByTestId('step-up-confirm'));
  expect(await screen.findByText('That password is not right.')).toBeTruthy();
  expect(mockPost).toHaveBeenCalledWith('/api/v1/auth/step-up', { body: { password: 'not-it' } });
  expect(onDone).not.toHaveBeenCalled();
  await fireEvent.press(screen.getByTestId('step-up-cancel'));
  expect(onDone).toHaveBeenCalledWith(false);
});

it('the hook settles ask() with the prompt result, and as cancelled on unmount', async () => {
  const hook = await renderHook(() => useStepUpPrompt());
  let answer: Promise<boolean> | undefined;
  await act(async () => { answer = hook.result.current.ask('password'); });
  expect(hook.result.current.prompt).not.toBeNull();
  await hook.unmount();
  await expect(answer).resolves.toBe(false);
});
