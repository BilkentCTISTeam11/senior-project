import { fireEvent, render, within } from '@testing-library/react-native';
import { Linking } from 'react-native';
import { PrivacyConsent } from '../account/PrivacyConsent';
import '../i18n';

describe('PrivacyConsent', () => {
  it('keeps the privacy-notice link reachable as its own control, outside the checkbox', async () => {
    const onChange = jest.fn();
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const screen = await render(<PrivacyConsent checked={false} onChange={onChange} />);

    const checkbox = screen.getByRole('checkbox');
    // The link must not live inside the single accessible checkbox row, or screen readers cannot reach it.
    expect(within(checkbox).queryByRole('link')).toBeNull();

    await fireEvent.press(screen.getByTestId('register-privacy-link'));
    expect(openURL).toHaveBeenCalledWith(expect.stringMatching(/\/privacy$/));
    // App Store 1.2: the terms of use are a second link of their own, named in the checkbox label.
    expect(screen.getAllByRole('link')).toHaveLength(2);
    await fireEvent.press(screen.getByTestId('register-terms-link'));
    expect(openURL).toHaveBeenLastCalledWith(expect.stringMatching(/\/terms$/));
    expect(onChange).not.toHaveBeenCalled();

    await fireEvent.press(checkbox);
    expect(onChange).toHaveBeenCalledWith(true);
  });

  it('a seller also gets the seller agreement link, named in the checkbox label', async () => {
    const openURL = jest.spyOn(Linking, 'openURL').mockResolvedValue(true);
    const screen = await render(<PrivacyConsent checked={false} onChange={jest.fn()} seller />);
    expect(screen.getAllByRole('link')).toHaveLength(3);
    await fireEvent.press(screen.getByTestId('register-seller-link'));
    expect(openURL).toHaveBeenLastCalledWith(expect.stringMatching(/\/seller-agreement$/));
  });
});
