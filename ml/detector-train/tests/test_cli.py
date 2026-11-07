"""CLI emits aggregate JSON and never echoes malformed or private inputs."""

import json
from types import SimpleNamespace

import pytest
from renoda_data.privacy import PrivacyError

from renoda_train import cli, train


@pytest.mark.parametrize('arguments', [[], ['fit'], ['evaluate'],
    ['fit', '--export', 'private-secret', '--profile', 'private-profile'],
    ['private-command'], ['status', '--private-secret'],
    ['fit', '--exp', 'private-secret']])
def test_malformed_arguments_are_redacted(arguments, capsys):
    with pytest.raises(SystemExit) as error:
        cli.main(arguments)
    assert error.value.code == 2
    captured = capsys.readouterr()
    assert captured.out == ''
    assert json.loads(captured.err) == dict(stage='arguments', error_type='ValueError')
    assert 'private-' not in captured.err


@pytest.mark.parametrize('command,result,exit_code', [
    (['status'], dict(runs=2, active=0, completed=1, stopped=1, tainted=0), 0),
    (['fit', '--export', 'private-secret'], dict(completed=1, stopped=0, epochs=2, steps=4), 0),
    (['fit', '--export', 'private-secret', '--resume'], dict(completed=0, stopped=1, epochs=1), 1),
    (['evaluate', '--run', 'private-secret', '--split', 'eval/private-name'],
     dict(score_definitions=2, splits=1), 0)])
def test_success_emits_counts_only(command, result, exit_code, monkeypatch, capsys):
    private = SimpleNamespace(startup=lambda: None)
    monkeypatch.setattr(cli, 'PrivateRoot', lambda: private)
    calls = []

    def action(*args):
        calls.append(args)
        return result

    monkeypatch.setattr(train, {'status': 'status', 'fit': 'fit', 'evaluate': 'evaluate_run'}[command[0]], action)
    assert cli.main(command) == exit_code
    captured = capsys.readouterr()
    assert captured.err == '' and json.loads(captured.out) == result
    assert 'private-' not in captured.out
    assert calls[0][0] is private
    if '--resume' in command:
        assert calls[0][-1] is True


@pytest.mark.parametrize('error,code', [(PrivacyError('private-root-secret'), 3),
    (RuntimeError('private-data-secret'), 1), (KeyboardInterrupt(), 130)])
def test_runtime_errors_redact_exception_values(error, code, monkeypatch, capsys):
    def fail():
        raise error

    monkeypatch.setattr(cli, 'PrivateRoot', fail)
    assert cli.main(['status']) == code
    captured = capsys.readouterr()
    assert captured.out == '' and 'private-' not in captured.err
    if code != 130:
        assert json.loads(captured.err) == dict(stage='status', error_type=type(error).__name__)


def test_model_export_flag_is_not_available(capsys):
    with pytest.raises(SystemExit) as error:
        cli.main(['evaluate', '--run', 'synthetic', '--export-model'])
    assert error.value.code == 2
    assert json.loads(capsys.readouterr().err)['stage'] == 'arguments'


def test_allow_tainted_val_is_an_explicit_fit_flag(monkeypatch, capsys):
    monkeypatch.setattr(cli, 'PrivateRoot', lambda: SimpleNamespace(startup=lambda: None))
    calls = []

    def fit(*args, **kwargs):
        calls.append(kwargs)
        return dict(completed=1, stopped=0)

    monkeypatch.setattr(train, 'fit', fit)
    assert cli.main(['fit', '--export', 'synthetic', '--allow-tainted-val']) == 0
    assert calls == [dict(allow_tainted_val=True)]
    assert json.loads(capsys.readouterr().out) == dict(completed=1, stopped=0)


def test_evaluate_test_split_is_routed_to_evaluate_run(monkeypatch, capsys):
    monkeypatch.setattr(cli, 'PrivateRoot', lambda: SimpleNamespace(startup=lambda: None))
    calls = []
    monkeypatch.setattr(train, 'evaluate_run', lambda *args: calls.append(args) or dict(score_definitions=2, splits=2))
    assert cli.main(['evaluate', '--run', 'yolox-x-full', '--split', 'test']) == 0
    assert calls[0][1:] == ('yolox-x-full', 'test')
    assert json.loads(capsys.readouterr().out) == dict(score_definitions=2, splits=2)
