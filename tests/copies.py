#!/usr/bin/env python3
"""Does a copy offer the pickers of the card it copies, and do the same with them (cards-copies.js)?

    python3 tests/copies.py                  # every permanent card in the card file (about a minute)
    python3 tests/copies.py --only "Name"    # just these cards

Each card is copied by Copy Enchantment on a small two-player board (tests/copies.js). Findings:
  abilities the copy lists other abilities than the card, or offers others to activate or fire (reminder text
            taken for one, the mana abilities of its land types missing)
  pickers   the copy shows another picker, player list, exchange, text change or number box
  counters  it did not enter with the counters the card enters with (a planeswalker's loyalty)
  list      its first picker offers other permanents
  result    the same pick does something else
  restore   a saved and reopened board loses what the pick did
  leftover  something of the card is still on it once it is no copy
For each Room (CR 709.5), with each combination of doors open, both kinds of copy (below):
  room      the Room itself has another name, cost or text than its open doors, or the copy has a door open
            from the start, or does something else than the Room with the same doors open
For each card with a line under a condition ("As long as ...", "During your turn, ..."), both a permanent that
enters as a copy of it and one that becomes a copy later, on your turn and on the opponent's:
  condition the copy has other such lines than the card, lists one among its abilities, takes one for met
            when the card does not (or the reverse), or does something else than the card; also once saved
            and reopened
For each card that asks for a choice or has Class, leveler or station lines, both a permanent that enters
as a copy of it (Copy Enchantment) and one that becomes a copy later (Mirage Mirror):
  choice    the card itself does not ask for the side, quality or player its words do, or the copy asks for
            another choice than it should (none made "as this enters" by one that became a
            copy later, CR 607.5a), or its row does not say which were never made
  chosen    the same choice does something else than on the card itself
  level     the same level or counters do something else, or it has no level of its own
  original  the original's choice or level changed with the copy's
For each creature card, with a Hill Giant to merge with (CR 708.2a, 708.10, 731.2):
  face-down a copy of it while it is face down is no nameless 2/2, or changes as it is turned up, or a copy
            of it is not one while face down, or not the copy again once turned up
  merged    a merged permanent is not turned over or phased as one, or is another afterwards
For each card that becomes or enters as "a copy of ..., except ..." (CR 707.9), either face:
  except    what follows "except" is not so of the copy, or it has a type nobody named
  crash     an error
Exits with 1 if there is any.
"""
import argparse, json, os, re, sys, tempfile
from concurrent.futures import ThreadPoolExecutor
import subprocess

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import sweep  # noqa: E402
import run  # noqa: E402

BASE = ['Grizzly Bears', 'Llanowar Elves', 'Hill Giant', 'Copy Enchantment', 'Mirage Mirror']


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
    findings, broken, faces, conditional, rooms, turned, excepted = [], [], 0, 0, 0, 0, 0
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
                faces += sum(int(l.split()[1]) for l in r.stdout.splitlines() if l.startswith('@@FACES '))
                conditional += sum(int(l.split()[1]) for l in r.stdout.splitlines() if l.startswith('@@CONDITIONS '))
                turned += sum(int(l.split()[1]) for l in r.stdout.splitlines() if l.startswith('@@TURNED '))
                rooms += sum(int(l.split()[1]) for l in r.stdout.splitlines() if l.startswith('@@ROOMS '))
                excepted += sum(int(l.split()[1]) for l in r.stdout.splitlines() if l.startswith('@@EXCEPT '))
                if '@@DONE' not in r.stdout:
                    broken.append((r.stderr or r.stdout)[-600:])
    for code, name, detail in sorted(findings):
        print('%-9s %s  %s' % (code, name, detail[:300] if not args.only else detail))
    for b in broken:
        print('A run stopped early:\n' + b)
    print('%d cards copied, %d of them with conditional lines, %d with choices or levels, %d Rooms, %d turned over, %d with "except", %d findings' % (len(pool), conditional, faces, rooms, turned, excepted, len(findings)))
    sys.exit(1 if findings or broken else 0)


if __name__ == '__main__':
    main()
