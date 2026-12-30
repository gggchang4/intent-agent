"""Read a trusted local Agent1 evaluation archive. No private fixtures are checked in."""
import hashlib
import json
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent


def load(path):
    return json.loads(path.read_text(encoding='utf-8'))


def cohort(root):
    # The archive's reader reconstructs the exact observation windows from source.
    sys.path.insert(0, str(root / 'benchmark' / 'v12'))
    import run12

    requests = {(row['task_id'], row['point']): req for row, req in run12.src.episodes()}
    folder = root / 'region-inputs' / 'abc' / 'session-run' / 'private'
    for point in ('before', 'after'):
        for cell in load(folder / f'cells-trial-{point}.json'):
            if cell['version'] != 'M':
                continue
            req = requests[cell['task_id'], point]
            path = (folder / cell['receipt']).resolve()
            if (not path.is_relative_to(folder) or run12.digest(path) != cell['sha256']
                    or run12.sha(run12.canonical(req)) != cell['input']):
                raise ValueError('Observation or receipt changed')
            result = load(path)
            capture = result['capture']
            wire = capture['wire']
            if hashlib.sha256(wire.encode()).hexdigest() != cell['request']:
                raise ValueError('Request changed')
            yield dict(id=cell['alias'], point=point, request=req, messages=json.loads(wire)['input'],
                       raw=capture['raw'], output=result['agent1'], context=result['agent2'], error=result['error'])


if __name__ == '__main__':
    root = Path(sys.argv[1]).resolve()
    samples = list(cohort(root))
    import run12
    subprocess.run(['node', str(HERE / 'replay.mjs'), *sys.argv[2:]], env=run12.isolated(),
                   input=json.dumps(samples, ensure_ascii=False).encode(), check=True)
