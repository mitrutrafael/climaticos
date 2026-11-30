"""Testes da CLI (main.py) e da proteção de segredos nos logs."""

from datetime import date

import main
from climaticos.extract.base import _redact


def _capture(monkeypatch):
    calls = {}

    def fake_run(config, start, end, **kw):
        calls.update(start=start, end=end)
        raise SystemExit(0)

    monkeypatch.setattr(main, "run_pipeline", fake_run)
    monkeypatch.setattr(main, "load_config", lambda **kw: object())
    return calls


def test_end_without_start_is_respected(monkeypatch):
    calls = _capture(monkeypatch)
    try:
        main.main(["--nasa-only", "--end", "2026-03-31", "--days", "10"])
    except SystemExit:
        pass
    assert calls == {"start": date(2026, 3, 21), "end": date(2026, 3, 31)}


def test_non_positive_days_rejected(monkeypatch):
    _capture(monkeypatch)
    assert main.main(["--nasa-only", "--days", "0"]) == 1


def test_redact_api_key():
    msg = "Max retries exceeded with url: /v2/historic/1?api-key=SEGREDO&start-timestamp=1"
    assert "SEGREDO" not in _redact(msg)
    assert "start-timestamp=1" in _redact(msg)
