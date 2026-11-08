import os
from pathlib import Path

import pytest

from m9_match import paths


def mode(p):
    return os.stat(p).st_mode & 0o777


def test_new_directories_are_700_including_created_parents(tmp_path):
    d = paths.ensure_private_dir(tmp_path / "a" / "b")
    assert mode(d) == 0o700 and mode(d.parent) == 0o700


def test_existing_directory_is_not_chmoded(tmp_path):
    d = tmp_path / "shared"
    d.mkdir()
    os.chmod(d, 0o755)
    paths.ensure_private_dir(d)
    assert mode(d) == 0o755


def test_home_and_its_parents_are_refused():
    home = Path.home()
    for p in (home, home.parent, Path("/")):
        with pytest.raises(ValueError):
            paths.ensure_private_dir(p)
        with pytest.raises(ValueError):
            paths.assert_outside_repo(p)


def test_subdirectory_of_home_is_allowed_in_principle():
    assert paths.assert_outside_repo(Path.home() / "m9-match-data" / "images").name == "images"
