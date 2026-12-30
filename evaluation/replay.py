"""Read a trusted local Agent1 evaluation archive. No private fixtures are checked in."""
import argparse
import hashlib
import statistics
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
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument('root', type=Path)
    group = parser.add_mutually_exclusive_group()
    group.add_argument('--bench', action='store_true', help='one warm-up and five timed replays')
    group.add_argument('--copies', action='store_true', help='also detach payload and observed trajectory')
    group.add_argument('--compare', type=Path, metavar='BASE_DEMO', help='trusted frozen baseline demo directory')
    args = parser.parse_args()
    root = args.root.resolve()
    samples = list(cohort(root))
    import run12
    batch = json.dumps(samples, ensure_ascii=False).encode()

    def run(*flags):
        proc = subprocess.run(['node', str(HERE / 'replay.mjs'), *flags], env=run12.isolated(),
                              input=batch, stdout=subprocess.PIPE, check=True)
        return json.loads(proc.stdout)

    if args.compare:
        # Counterbalance order across fresh processes. Both versions use the
        # same data, assertions, local delivery path and network interlock.
        results = {'baseline': [], 'branch': []}
        for pair in range(4):
            for key in (reversed(results) if pair % 2 else results):
                flags = ['--demo', str(args.compare.resolve())] if key == 'baseline' else []
                row = run('--bench', *flags)
                results[key].append(row)
                print(key, row['warmMs'], row['peakRssKiB'], flush=True)
        for key, runs in results.items():
            times = [ms for row in runs for ms in row['warmMs']]
            peaks = [row['peakRssKiB'] for row in runs]
            print(key, dict(medianMs=statistics.median(times), rangeMs=[min(times), max(times)],
                            medianPeakMiB=round(statistics.median(peaks) / 1024, 1),
                            rangePeakMiB=[round(x / 1024, 1) for x in (min(peaks), max(peaks))]))
    else:
        flags = ['--bench'] if args.bench else ['--copies'] if args.copies else []
        print(json.dumps(run(*flags), separators=(',', ':')))
