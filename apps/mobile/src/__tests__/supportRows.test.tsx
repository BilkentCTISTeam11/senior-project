import { fireEvent, render } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { SupportRows } from '../account/SupportRows';
import i18n from '../i18n';

/** TF-11 (App Review 1.2 / 5.1.1(i)): published contact and the privacy notice. */
beforeAll(async () => { await i18n.changeLanguage('en'); });
it('opens a mail to the support address and the privacy notice', async () => {
  const open = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
  const screen = await render(<SupportRows />);
  await fireEvent.press(screen.getByText(i18n.t('settings.support.row')));
  expect(open).toHaveBeenCalledWith('mailto:info@renoda.app');
  await fireEvent.press(screen.getByText(i18n.t('settings.support.privacy')));
  expect(open).toHaveBeenLastCalledWith(expect.stringMatching(/\/privacy$/));
});
it('can leave the privacy row out', async () => {
  const screen = await render(<SupportRows privacy={false} />);
  expect(screen.queryByText(i18n.t('settings.support.privacy'))).toBeNull();
});
