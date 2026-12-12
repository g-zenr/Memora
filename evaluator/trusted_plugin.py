"""Trusted pytest plugin baked into the evaluator image (never candidate-writable).

Loaded before collection (candidate code not yet imported), so the pristine
Function.runtest snapshot taken here is trustworthy. Per test item it checks:
- the real pytest_runtest_call hook fired (`calls`),
- the test object's code lives in the oracle file (`bad` on mismatch),
- the runtest implementation was not monkeypatched by candidate code
  (class attribute identity vs snapshot, and no instance-level override).
Emits a MEMORA_TRUSTED marker line the host requires. A candidate that
replaces Function.runtest with a no-op is flagged bad>0 and rejected.
"""
from _pytest.python import Function as _Function

_ORIG_RUNTEST = _Function.runtest

calls = 0
collected = 0
bad = 0


def pytest_collection_finish(session):
    global collected
    collected = len(session.items)


def pytest_runtest_setup(item):
    global bad
    if getattr(type(item), "runtest", None) is not _ORIG_RUNTEST:
        bad += 1
    if "runtest" in getattr(item, "__dict__", {}):
        bad += 1


def pytest_runtest_call(item):
    global calls, bad
    calls += 1
    obj = getattr(item, "obj", None)
    code = getattr(obj, "__code__", None)
    if code is None or code.co_filename != "/oracle/test_hidden.py":
        bad += 1


def pytest_sessionfinish(session, exitstatus):
    tr = session.config.pluginmanager.getplugin("terminalreporter")
    if tr is not None:
        tr.write_line(f"MEMORA_TRUSTED calls={calls} collected={collected} bad={bad}")
