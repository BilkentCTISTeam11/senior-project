"""Public image licences: only CC0 / public domain / CC BY / CC BY-SA reach an export."""

import pytest

from renoda_data import export


@pytest.mark.parametrize('value, kind', [
    # Distinct values of the production public manifest.
    ('https://creativecommons.org/licenses/by/2.0/', 'cc-by'),
    ('http://creativecommons.org/licenses/by/2.0/', 'cc-by'),
    ('http://creativecommons.org/licenses/by-sa/2.0/', 'cc-by-sa'),
    ('http://flickr.com/commons/usage/', 'pd'),
    ('http://www.usa.gov/copyright.shtml', 'pd'),
    # Other versions and Commons-style names.
    ('https://creativecommons.org/licenses/by-sa/4.0/', 'cc-by-sa'),
    ('https://creativecommons.org/licenses/by/3.0', 'cc-by'),
    ('https://creativecommons.org/publicdomain/zero/1.0/', 'pd'),
    ('https://creativecommons.org/publicdomain/mark/1.0/', 'pd'),
    ('CC0', 'pd'), ('CC0 1.0', 'pd'), ('Public domain', 'pd'), ('PD', 'pd'), ('PD-old-70', 'pd'),
    ('PD-US', 'pd'), ('CC BY 4.0', 'cc-by'), ('CC BY-SA 2.0', 'cc-by-sa'), ('cc-by-sa-4.0', 'cc-by-sa'),
    ('CC BY', 'cc-by'), ('  CC  BY-SA 3.0 ', 'cc-by-sa'),
    # Ported (jurisdiction) versions seen on Commons.
    ('CC BY-SA 3.0 es', 'cc-by-sa'), ('CC BY-SA 2.0 de', 'cc-by-sa'), ('CC BY 2.5 it', 'cc-by'),
])
def test_allowed_licences_normalise(value, kind):
    assert export.licence_kind(value) == kind


@pytest.mark.parametrize('value', [
    None, '', '   ', 'unknown', 'synthetic BY', 'All rights reserved', 'GFDL',
    'http://creativecommons.org/licenses/by-nc-sa/2.0/', 'http://creativecommons.org/licenses/by-nc/2.0/',
    'http://creativecommons.org/licenses/by-nc-nd/2.0/', 'http://creativecommons.org/licenses/by-nd/2.0/',
    'CC BY-NC 4.0', 'CC BY-ND 4.0', 'CC BY-NC-SA 4.0', 'cc-by-nc-4.0', 'PD-nc', 'CC BY 4.0 extra', 'CC BY 4.0 nc', 'CC BY-SA 3.0 nd', 'CC BY 3.0 e', 'CC BY 3.0 sa', 'CC BY 3.0 esp',
    'https://example.org/licenses/by/2.0/', 42,
])
def test_disallowed_or_unknown_licences_raise_value_free(value):
    with pytest.raises(export.DisallowedLicence) as error:
        export.licence_kind(value)
    assert str(error.value) == 'DisallowedLicence'
