"""Trusted in-container evaluator entrypoint (baked into the image).

Order matters (reviewer P0 recheck): pytest is imported BEFORE the
candidate repo touches sys.path, and the repo is APPENDED (not inserted),
so a candidate-supplied pytest.py/pytest-package or sitecustomize.py can
never become the test runner or pre-test hook. Pytest is then invoked
programmatically with confcutdir pinned to the oracle directory so
candidate conftest.py files cannot load.
"""
import sys

import pytest  # trusted import first, before any candidate path manipulation

REPO = "/eval/repo"
ORACLE_TEST = "/oracle/test_hidden.py"


def main() -> int:
    sys.path.append(REPO)  # candidate code importable by oracle tests; lowest precedence
    return int(pytest.main([
        ORACLE_TEST, "-q", "-p", "no:cacheprovider", "-p", "trusted_plugin",
        "--confcutdir=/oracle", "-o", "pythonpath=",
    ]))


if __name__ == "__main__":
    raise SystemExit(main())
