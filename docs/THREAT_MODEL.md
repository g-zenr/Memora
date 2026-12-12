# MEMORA V0.3 threat model (offline scope)

## Assets / boundaries
In the **Docker agent variant** (the S02 isolation configuration), trusted
host runner + store never enter the agent environment: the agent sees only
the staged synthetic repo copy + final prompt; oracle, seeds, DB,
known-good patches, host HOME/credentials, other runs, and the Docker
socket are unreachable (internal-only network, no such mounts).
In the **host-run variant** (E2E-02 mechanism evidence only, NOT isolation),
the OpenCode child runs as the normal user with host filesystem/network
access despite clean env/cwd — it is explicitly not an isolation boundary
(see BLOCKERS B-06) and is used only to prove CLI/protocol integration
with the benign local mock.

## Threats and controls (evidence in state/ACCEPTANCE_MATRIX.json)
| Threat | Control | Residual |
|---|---|---|
| Host skill/config inheritance via ancestors (P0-1/S01) | Work staged under `C:\Users\Public\memora-runtime\<run>` (outside user-profile ancestors); clean allowlisted env (HOME/XDG/APPDATA inside run dir); observed `<available_skills>` inventory on tool-bearing requests must equal frozen allowlist `["opencode","report"]` (loaded pre-run) or the trial aborts; planted ancestor canary test proves abort | Public staging only removes ancestor discovery — the host-run process still shares the user account (B-06); the Docker variant (internal network) is the isolated configuration. Allowlist file is same-user writable, so this is tamper-evidence, not a trust root. OpenCode skill discovery changes across versions -> allowlist re-capture required on upgrade |
| Agent reads DB/oracle/seeds/credentials (S02) | **Docker variant**: only staged repo mount, no socket, `--cap-drop ALL`, non-root, no-new-privileges, limits, internal-only network; evaluator network=none. **Host variant: NOT isolated** (same user/FS/network; external_directory deny in config is a speed bump, not a boundary) — excluded from S02 evidence | Container escape residual risk remains (documented, not claimed absolute) |
| Network egress to attacker/host (S02/S03) | Docker agent: `--internal` network shared only with mock container (agent has no route to host/internet). Evaluator: `--network none` (proven by network-probe patch test). Host-run variant: **no egress control over the agent process**; only the mock *server* binds 127.0.0.1 | Host-run variant excluded from egress evidence; Docker variant is the enforcing configuration |
| Prompt injection via memory (S06) | History = labeled untrusted JSON in fenced block, delimiter/backtick escaping, fixed preamble (no permissions), deterministic tests. Never treated as sandbox | Real-model injection resistance is E2E-06 (gated); deterministic containment only claimed |
| Local-only/wrong-project leak (S05) | Eligibility filter (project + verified + may_leave_device + freshness) runs BEFORE ranking; canary guard in prompt builder; mock-boundary assertion in E2E-02 | Gateway-side semantic leak detection not available (no live gateway; by design) |
| Malicious patch (S04/E2E-03) | Frozen patch capture rejects symlinks/junctions (reparse points), traversal, absolute/drive paths (incl. `deleted[]`), binary, oversize, oracle/test paths, and interpreter/test-runner hooks (`sitecustomize.py`, `conftest.py`, `*.pth`, `pytest.py`/`pytest/` package, pytest configs); **scored patches are allowlisted to pristine-repo files only** (new files rejected); evaluated only in a disposable network-none container against pristine repo + external oracle via a trusted wrapper that imports pytest BEFORE the candidate repo is appended to sys.path (lowest precedence), confcutdir pinned to /oracle; pass requires exit 0 AND an attested pytest summary (≥1 passed, no failed/error). Docker unavailable ⇒ scoring BLOCKED (no host execution) | Residual: candidate code runs inside the evaluator container during the oracle tests themselves (imports of pristine-path modules); black-box assertions + no network + read-only rootfs bound, but do not eliminate, in-process tampering |
| Budget/authorization abuse (S03/S11) | Deny-by-default owner JSON re-read + hashed at doctor and verified against intake MANIFEST.sha256 when present (drift denies; missing manifest = no anchor, documented fail-open consistency check, not an external trust root); live_gate fails closed on unknown cost/missing caps/credential path/protocol-hash mismatch; engine wires the atomic reservation ledger (live: reserve worst-case before dispatch, BudgetError ⇒ blocked run; denied/offline runs record distinct zero-cost entries); duplicate reservations refused | Live adapter itself remains gate-only (WP05/06 gated) — reserve path executes only when the gate passes, which requires owner approval that does not currently exist |
| State corruption / duplicate scoring (S10/S11) | SQLite FK + transactions (rollback tested), integrity_check, snapshot manifest sha256 fails closed, atomic manifest writes with duplicate-run and duplicate-scoring refusal, crash-resume test | .runtime lives on OneDrive-synced path: atomic replace uses bounded retry for transient locks |
| Secret leakage in logs | Env built from allowlist (tests assert injected secret keys absent); mock logs contain prompts (synthetic only) + hashes; no real credentials exist in offline mode | Mock request logs store full synthetic prompts by design for treatment audit; never reuse with real data |

## Explicitly not claimed
No production security claim. No real-model injection resistance, efficacy,
cost, or training claims. Live gateway path BLOCKED (owner authorization all
false); see state/BLOCKERS.md.
