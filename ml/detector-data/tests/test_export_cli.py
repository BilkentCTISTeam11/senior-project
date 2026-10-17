"""CLI privacy/network boundaries without datasets or real network requests."""

import json
import socket
from types import SimpleNamespace

import pytest

from renoda_data import cli, export, public_meta
from renoda_data.privacy import PrivacyError


def test_fetch_meta_does_not_open_private_root_or_block_its_network_boundary(monkeypatch):
    original = socket.create_connection

    def fetch():
        assert socket.create_connection is original
        return {'downloaded': 4}

    def forbid():
        raise AssertionError('private root opened for public metadata fetch')

    monkeypatch.setattr(cli, 'PrivateRoot', forbid)
    monkeypatch.setattr(public_meta, 'fetch_meta', fetch)
    assert cli.execute(cli.parser().parse_args(['public', 'fetch-meta'])) == {'downloaded': 4}


@pytest.mark.parametrize('command', ['public', 'export', 'export-test'])
def test_prepare_and_exports_use_private_guard_offline_and_leave_lock_to_exporter(monkeypatch, command):
    calls = []
    private = SimpleNamespace(startup=lambda: calls.append('startup'))
    monkeypatch.setattr(cli, 'PrivateRoot', lambda: private)
    monkeypatch.setattr(cli, 'load_config', lambda _: {})

    def forbid_lock(_):
        raise AssertionError('CLI must not wrap public preparation/export in a pipeline lock')

    def offline_assertion():
        with pytest.raises(PrivacyError):
            socket.create_connection(('example.invalid', 1))

    def prepare(config):
        offline_assertion()
        assert config == 'synthetic.yaml'
        return {'images': 2}

    def dataset(guard, name, config, test=False):
        offline_assertion()
        assert guard is private and name == 'synthetic' and config == 'synthetic.yaml'
        assert test is (command == 'export-test')
        return {'images': 2}

    monkeypatch.setattr(cli, 'pipeline_lock', forbid_lock)
    monkeypatch.setattr(public_meta, 'prepare', prepare)
    monkeypatch.setattr(export, 'export_dataset', dataset)
    args = ['public', 'prepare', 'synthetic.yaml'] if command == 'public' else [
        command, 'synthetic', '--config', 'synthetic.yaml']
    assert cli.execute(cli.parser().parse_args(args)) == {'images': 2}
    assert calls == ['startup']


def test_cli_error_does_not_print_exception_values(monkeypatch, capsys):
    def fail(_):
        raise ValueError('synthetic private filename token consent')

    monkeypatch.setattr(cli, 'execute', fail)
    assert cli.main(['export', 'synthetic', '--config', 'synthetic.yaml']) == 1
    captured = capsys.readouterr()
    assert captured.out == ''
    assert json.loads(captured.err) == {'stage': 'export_failed', 'error_type': 'ValueError'}


def test_deployed_revision_stamp_must_be_full_git_sha(monkeypatch):
    monkeypatch.setenv('RENODA_DATA_GIT_COMMIT', 'a' * 40)
    assert export.git_commit() == 'a' * 40
    for value in ('', 'unknown', 'abc123', '../synthetic'):
        monkeypatch.setenv('RENODA_DATA_GIT_COMMIT', value)
        with pytest.raises(ValueError, match='SourceRevisionRequired'):
            export.git_commit()
