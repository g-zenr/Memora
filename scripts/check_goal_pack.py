"""Validate starter file structure only; not runtime or product acceptance."""
from pathlib import Path
import json, re
root = Path(__file__).resolve().parents[1]
master = (root / 'MASTER_GOAL.md').read_text(encoding='utf-8')
paths = re.findall(r'(?:spec|work|reference|state)/[A-Za-z0-9_.-]+\.(?:md|json)', master)
paths += ['AGENTS.md','MASTER_GOAL.md','OWNER_AUTHORIZATION.json','GOAL_STATE.json','START_GOAL.txt','README_START_HERE.md']
for p in set(paths):
    assert (root / p).is_file(), f'missing {p}'
for p in root.rglob('*.json'):
    json.loads(p.read_text(encoding='utf-8'))
assert len(json.loads((root/'state/ACCEPTANCE_MATRIX.json').read_text())['gates']) == 19
assert (root/'START_GOAL.txt').read_text().startswith('/goal ')
print(f'PASS starter structure: {len(set(paths))} referenced files; JSON valid; 19 acceptance gates. Product not tested.')
