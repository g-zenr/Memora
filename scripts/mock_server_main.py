"""Container entrypoint: run MockProvider bound to all interfaces.

Used solely inside the dedicated internal-only Docker network for the
docker-agent E2E-02 variant. Never expose on a routable network.
"""
import sys
import time
from pathlib import Path

sys.path.insert(0, "/app")
from runner.mock_provider import MockProvider  # noqa: E402

log_dir = Path(sys.argv[1]) if len(sys.argv) > 1 else Path("/log")
import os as _os
_key_hex = _os.environ.get("MEMORA_MOCK_SIGN_KEY", "")
sign_key = bytes.fromhex(_key_hex) if _key_hex else None
mock = MockProvider(log_dir, bind_host="0.0.0.0", bind_port=18099, sign_key=sign_key)
mock.thread.start()
Path("/tmp/mock.port").write_text(str(mock.port))
print("mock listening on 0.0.0.0:18099", flush=True)
try:
    while True:
        time.sleep(3600)
except KeyboardInterrupt:
    pass
