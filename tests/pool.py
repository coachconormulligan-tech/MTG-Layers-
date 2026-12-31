#!/usr/bin/env python3
"""Probes over every card, each a question one card at a time can answer.

    python3 tests/pool.py                       Run every probe over the whole pool
    python3 tests/pool.py twin                  One probe
    python3 tests/pool.py twin --only "Moat;Shadowspear"

A probe is tests/probes/<name>.js: a `probe(card, faceIndex, out)` that calls out({ w: "what", a: ..., b: ... })
for each thing that is wrong. It runs inside tests/sweep.js (its witness board, resetBoard, addCard) after
tests/probes/common.js. No output is what a probe should give; exit code 1 when one gives any.

  twin   The same creature printed twice, its keywords a line each and in one comma list ("Flying, vigilance,
         haste": 1,159 cards print one), must fare alike under every card, and be in the same target lists.
  order  The order in which targets are picked decides nothing: each card with a target beside a spell and an Aura on
         the same creature, all picked in the order of the rows and in the opposite one.
  modes  How many modes each modal spell and trigger lets one choose, against its header as the probe reads it, with its
         "If …, choose both instead" met and not; and each mode of a trigger with several does what its words alone do.
  ends   One effect ends while another holds: an Aura on a land that is no creature any more stays if its own words make it
         one and falls off if not, saved boards too; and nothing has a creature type without being a creature.
  emblems   What gives an emblem gives exactly that: one, to the player it names, with the quoted abilities; it does what the same emblem added by
         hand does, is saved, and goes with its row.
  negative  A number worked out of a negative power or toughness is 0: "+X/+X, where X is its power" never takes anything away.
  variants  "The same is true for …" gives each variant ("protection from black", "swampwalk") of what it lists.
  lines     A permanent that loses its abilities goes on with the lines that change a type, a color or a text, and with no other (CR 613.6).
  counters  Every kind of counter a card names does what CR 122.1 says: +X/+Y, the keyword counters, hone, and nothing for the rest.
  targets   "Can't be the target of …" keeps a permanent out of the lists of those spells and abilities, and of no others.
  turning   A double-faced permanent can't be turned face down (the menu says so) nor transform while face down (CR 712); any other card turned down and up is itself.
            Turned down while it is a copy, a creature has nothing of its own.
  amount    "+X/+X", "-X/-Y": every amount has a number, a count or a box behind it.
  says      What an opened layer says of an effect is the card's own sentence, and the one that makes it: without it that effect is gone.
  itself    Where a condition or cost names only the card itself, "it" is the card: no list, and nothing left without its target.
  types     "Is a green Elk creature" leaves no other card type (CR 205.1a), "becomes an artifact creature" leaves them all (CR 205.1b).
  except    A copy "except it's 7/7" or "except it's black" does not take the ability that defines that (CR 707.9d).
  cause     An opened layer marks, in the sentence of every effect, the words that make it: the "4/4" in layer 7, "green" in layer 5.
  textbox   What a permanent gains stands in its text box where cards print it, and its own lines never move.
"""
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor

import sweep

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
PROBES = os.path.join(ROOT, 'tests', 'probes')
MAIN = r"""
  const cards = JSON.parse(readFile(_args[1]));
  for (const card of cards) {
    const isRoom = (card.card_faces || []).some(f => (f.type_line || '').includes('Room'));
    const multi = card.card_faces && card.card_faces.length >= 2 && !isRoom &&
      (TRANSFORMABLE_LAYOUTS.has(card.layout) || _hasChooseableFaces(card) || _isTransformingToken(card) || card.layout === 'battle' || card.layout === 'flip');
    for (let fi = 0; fi < (multi ? card.card_faces.length : 1); fi++) {
      const name = multi ? card.card_faces[fi].name : card.name;
      const say = (o) => print('@@L ' + JSON.stringify(Object.assign({ n: name, r: card.edhrec_rank || 1000000 }, o)));
      try { probe(card, fi, say); }
      catch (e) { say({ w: 'crash', a: String(e && e.message), b: String(e && e.stack).split('\n').slice(0, 3).join(' < ') }); }
      witnessBoard = false; extraW = [];
    }
  }
})();
"""


def run(name, only=None, procs=0):
    """The probe's lines, most played cards first."""
    cards, _ = sweep.load_cards(only, None, sweep.CARD_FIELDS + ('edhrec_rank', 'legalities'))
    cards = [c for c in cards if only or sweep.legal_or_unreleased(c)]
    cards.sort(key=lambda c: c.get('edhrec_rank') or 10 ** 6)
    return run_script(open(os.path.join(PROBES, name + '.js'), encoding='utf-8').read(), cards, procs), len(cards)


def run_script(probe, cards, procs=0):
    """What the text of a probe says of these cards."""
    procs = procs or max(2, (os.cpu_count() or 4) - 1)
    src = open(os.path.join(ROOT, 'tests', 'sweep.js'), encoding='utf-8').read()
    at = src.index('(function main() {')
    main = src[at:]
    main = main[:main.index("  print('@@KEYWORDS '")] + MAIN
    work = tempfile.mkdtemp(prefix='probe-')
    try:
        script, scripts = os.path.join(work, 'probe.js'), os.path.join(work, 'scripts.json')
        open(script, 'w', encoding='utf-8').write(src[:at] + open(os.path.join(PROBES, 'common.js'), encoding='utf-8').read() + '\n' + probe + '\n' + main)
        json.dump(sweep.app_scripts(), open(scripts, 'w'))
        engine = sweep.engine_cmd()[0]

        def part(k):
            path = os.path.join(work, 'c%d.json' % k)
            json.dump(cards[k::procs * 6], open(path, 'w'))
            cmd = [engine, script] + ([] if 'node' in os.path.basename(engine) else ['--']) + [scripts, path]
            r = subprocess.run(cmd, cwd=ROOT, capture_output=True, text=True)
            found = [json.loads(l[4:]) for l in r.stdout.splitlines() if l.startswith('@@L ')]
            if r.returncode:
                found.append({'n': '(engine)', 'r': 0, 'w': 'crash', 'a': (r.stderr or r.stdout)[-400:], 'b': ''})
            return found
        with ThreadPoolExecutor(procs) as ex:
            out = [x for o in ex.map(part, range(min(len(cards), procs * 6))) for x in o]
        return sorted(out, key=lambda x: (x['r'], x['n']))
    finally:
        shutil.rmtree(work, ignore_errors=True)


def main():
    args = sys.argv[1:]
    only = None
    if '--only' in args:
        k = args.index('--only')
        only = set(args[k + 1].split(';'))
        del args[k:k + 2]
    procs = 0
    if '--procs' in args:
        k = args.index('--procs')
        procs = int(args[k + 1])
        del args[k:k + 2]
    names = args or sorted(f[:-3] for f in os.listdir(PROBES) if f.endswith('.js') and f != 'common.js')
    bad = 0
    for name in names:
        found, n = run(name, only, procs)
        for x in found:
            print('%-6s %s | %s | %s' % (x['r'], x['n'], x.get('w', ''), ' '.join(str(x[k])[:400] for k in ('a', 'b') if k in x)))
        print('%s: %d of %d cards with a finding, %d lines' % (name, len({x['n'] for x in found}), n, len(found)))
        bad += len(found)
    sys.exit(1 if bad else 0)


if __name__ == '__main__':
    main()
