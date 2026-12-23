#!/usr/bin/env python3
"""Does a copy offer the pickers of the card it copies, and do the same with them (cards-copies.js)?

    python3 tests/copies.py                  # every permanent card in the card file (under a minute)
    python3 tests/copies.py --only "Name"    # just these cards

Each card is copied by Copy Enchantment on a small two-player board (tests/copies.js). Findings:
  pickers   the copy shows another picker, player list, exchange, text change or number box
  list      its first picker offers other permanents
  result    the same pick does something else
  restore   a saved and reopened board loses what the pick did
  leftover  something of the card is still on it once it is no copy
  crash     an error
Exits with 1 if there is any.
"""
import argparse, json, os, re, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
import subprocess

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sweep  # noqa: E402
import run  # noqa: E402

BASE = ['Grizzly Bears', 'Llanowar Elves', 'Hill Giant', 'Copy Enchantment']


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--only', nargs='+', metavar='NAME')
    args = ap.parse_args()
    every = sweep.load_cards()
    every = every[0] if isinstance(every, tuple) else every
    base = {}
    for c in every:
        if c['name'] in BASE and 'Token' not in c.get('type_line', ''):
            base.setdefault(c['name'], c)
    pool = [c for c in every if (c['name'] in args.only if args.only else True)
            and not re.search(r'\b(Instant|Sorcery|Token|Emblem|Plane|Phenomenon|Scheme|Vanguard|Dungeon|Conspiracy|Card|Stickers)\b', (c.get('type_line') or '').split('//')[0])]
    jobs = max(1, (os.cpu_count() or 4) - 1)
    cmd = [x.replace('tests/harness.js', 'tests/copies.js') for x in run.engine_cmd()]
    findings, broken = [], []
    with tempfile.TemporaryDirectory() as tmp:
        scripts = os.path.join(tmp, 'scripts.json')
        json.dump(run.app_scripts(), open(scripts, 'w'))

        def shard(k):
            path = os.path.join(tmp, 'cards%d.json' % k)
            with open(path, 'w') as f:
                json.dump({'base': base, 'cards': pool[k::jobs]}, f)
            return subprocess.run(cmd + [scripts, path], cwd=run.ROOT, capture_output=True, text=True)
        with ThreadPoolExecutor(jobs) as ex:
            for r in ex.map(shard, range(jobs)):
                findings += [json.loads(l[4:]) for l in r.stdout.splitlines() if l.startswith('@@F ')]
                if '@@DONE' not in r.stdout:
                    broken.append((r.stderr or r.stdout)[-600:])
    for code, name, detail in sorted(findings):
        print('%-9s %s  %s' % (code, name, detail[:300]))
    for b in broken:
        print('A run stopped early:\n' + b)
    print('%d cards copied, %d findings' % (len(pool), len(findings)))
    sys.exit(1 if findings or broken else 0)


if __name__ == '__main__':
    main()
