"""Cross-platform verification entry point: python scripts/verify.py [--suites unit e2e]"""
import sys
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
from runner.cli import main  # noqa: E402

if __name__ == "__main__":
    argv = ["verify"] + sys.argv[1:]
    raise SystemExit(main(argv))
