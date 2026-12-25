#!/usr/bin/env python3
"""Save-and-restore check of every audit unit's pickers.

    python3 tests/roundtrip.py --pilot          # the audit's 300 pilot cards
    python3 tests/roundtrip.py                  # every card (about three minutes)
    python3 tests/roundtrip.py --only "Name"    # these cards, every unit printed

A saved board replays a fired ability's text as the fire-time rewrites left it (Battlefield.restore
-> _addAbilityPseudo in cards-battlefield.js), so anything read off the text before those rewrites
is lost on restore unless it is read off the printed fullText (Kitesail Larcenist's
_onePickPerPlayer, fixed in daf8fa7). tests/audit.js --roundtrip fires each audit unit exactly as
the audit does (spells, triggered and activated abilities, their options, quoted abilities from
the permanent that gets them), gives its first picker its first candidate (an "attach any number of Equipment" up to three), records the
pseudo-permanent's fields, its effects and every list the site's pickers offer (target pickers of
each kind, player, copy, reference, text-change and exchange lists), then serializes the board,
restores it and records the same of the restored pseudo-permanent. Each record also holds the
source the ability was fired from (its permanent's whole record, or the command-zone commander)
and the board around it (every permanent's final state, the players' zones, exile, mutate stacks,
bestow links).

It does the same for each card's own permanent (unit "own"), on a board of its own with what its
row in the timeline asks for set as a player would: the fixed choices, X = 2 then typed as 3, every
additional-cost toggle on, a CDA value, a Class at its last level, a leveler or Spacecraft past its
last threshold, a Saga at its last chapter, its first target (the permanent an Aura is attached
to), its player pickers, its reference pick and its copy picker's first permanent. The record then
also holds its final state and the lists of its Equip / Reconfigure / Fortify pop-ups. A
double-faced card is also turned over (flipCard, "own (flipped)") and a card with morph, megamorph
or disguise turned face down ("own (face down)"). Each Equip / Reconfigure / Fortify ability
attaches it to the last permanent its pop-up lists ("equip"), each Crew / Saddle line is used
("crew", "saddle"), and a commander's eminence abilities ("in the command zone or on the
battlefield") are fired from the command zone ("command zone"), each pseudo-permanent saved and
restored. A difference is a finding:

  rt-picker   a picker list or picker kind differs after restore
  rt-flag     a flag on the object (a field starting with "_") or the picker info differs
  rt-effects  the effects differ (and no list or flag does)
  rt-final    the object's final state differs
  rt-source   the source's record differs
  rt-board    another permanent's final state or a zone differs
  rt-field    some other field differs
  rt-lost     the object is not on the restored board
  rt-pick-dropped  a target or other pick is gone, or other, after X was typed again or a choice was made again
  rt-turned   turned face down and up again, without a save, it is not what it was (a choice made as it entered no longer used)
  rt-graveyard  what a card does from the graveyard (Anger) has another place in timestamp order
  rt-alone    the card alone on the board is not what it is beside a card whose effect reaches nothing
  rt-stolen-back  taken by another player and given back, it is not what it was (who "you" is in its lists)
  rt-stolen-source  fired by a player who took the card, an ability is not what it is fired from that player's own card
  rt-later  what the spell or fired ability gave a permanent changed or went once everything else had left the board and the players'
     hands, graveyards and counters were emptied: amounts and "if"s are worked out once, as it resolves ("before" what it had then)
  rt-changed-text  with one word of its text changed (Mind Bend), it is not what the card printed with the other word is ("before")
  rt-not-applied  Crew, Saddle or an eminence ability made no pseudo-permanent
  rt-crash    serialize or restore threw

What a live action leaves differently from a fresh add is found here too (the restore adds the card
as it is now): a card turned over keeping its old face's Saga data, a new X not shown in its
ability text. A recipe cannot see those, as a fixture is a restored board.

Writes tests/roundtrip/report.md and findings.json. No network.
"""
import argparse
import json
import os
import sys
from collections import Counter, defaultdict

sys.path.insert(0, os.path.dirname(os.path.abspath(__file__)))
import audit  # noqa: E402
import sweep  # noqa: E402

OUT_DIR = os.path.join(audit.ROOT, 'tests', 'roundtrip')

_engine_cmd = audit.engine_cmd
audit.engine_cmd = lambda: _engine_cmd() + ['--roundtrip']


def findings_of(records):
    out = []
    for r in records:
        for u in r.get('units', []):
            for f in u.get('findings', []):
                if f.get('check') == 'roundtrip' or f.get('code') == 'crash':
                    out.append((r, u, f))
    return out


def describe(f):
    if f.get('error'):
        e = f['error']
        return '%s at %s: %s' % (e.get('stage'), e.get('where'), e.get('msg'))
    return '; '.join('%s: %s -> %s' % (d['path'], d['before'], d['after']) for d in f.get('diffs', []))


def write_report(records, scope):
    os.makedirs(OUT_DIR, exist_ok=True)
    found = findings_of(records)
    units = sum(len(r.get('units', [])) for r in records)
    errors = [(r, e) for r in records for e in r.get('errors', [])]
    by_path = defaultdict(list)
    for r, u, f in found:
        paths = sorted({d['path'].split('.')[0] + '.' + d['path'].split('.')[1] if d['path'].count('.') else d['path']
                        for d in f.get('diffs', [])}) or [f['code']]
        by_path[', '.join(paths)].append((r, u, f))
    lines = ['# Save-and-restore check (%s)' % scope, '',
             '%d faces, %d units round-tripped, %d findings, %d card errors.' % (len(records), units, len(found), len(errors)), '']
    for key, items in sorted(by_path.items(), key=lambda kv: -len(kv[1])):
        lines.append('## %s (%d)' % (key, len(items)))
        lines.append('')
        for r, u, f in sorted(items, key=lambda x: (x[0].get('edhrec') or 10 ** 9, x[0]['name'])):
            lines.append('- **%s** %s [%s]: %s' % (r['name'], audit.unit_label(u), f['code'], audit.md(describe(f))[:900]))
        lines.append('')
    if errors:
        lines.append('## Card errors (%d)' % len(errors))
        lines.append('')
        for r, e in errors[:200]:
            lines.append('- **%s**: %s at %s: %s' % (r['name'], e.get('stage'), e.get('where'), audit.md(e.get('msg', ''))))
    with open(os.path.join(OUT_DIR, 'report.md'), 'w') as fh:
        fh.write('\n'.join(lines) + '\n')
    with open(os.path.join(OUT_DIR, 'findings.json'), 'w') as fh:
        json.dump([{'name': r['name'], 'face': r['face'], 'unit': audit.unit_label(u), 'code': f['code'],
                    'diffs': f.get('diffs'), 'error': f.get('error')} for r, u, f in found], fh, indent=1)
    return units, found, errors


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('--pilot', action='store_true', help='Only the audit pilot cards')
    ap.add_argument('--only', nargs='+', metavar='NAME', help='Only these cards; print every unit')
    args = ap.parse_args()
    fields = sweep.CARD_FIELDS + audit.EXTRA_FIELDS
    if args.only:
        cards, _ = sweep.load_cards(only=set(args.only), fields=fields)
    else:
        cards, _ = sweep.load_cards(fields=fields)
        if args.pilot:
            cards = audit.pilot_cards(cards)
    scope = 'only' if args.only else ('pilot' if args.pilot else 'whole pool')
    print('Round-tripping %d cards (%s)' % (len(cards), scope))
    records, _ = audit.run_audit([audit.strip_extra(c) for c in cards])
    audit.add_ranks(records, cards)
    if args.only:
        for r in records:
            for u in r.get('units', []):
                fs = [f for f in u.get('findings', [])]
                picked = [i.get('pick') for i in u.get('infos', []) if i.get('code') == 'rt-picked']
                print('%s / %s: %s%s' % (r['name'], audit.unit_label(u), 'ok' if not fs else ', '.join(f['code'] for f in fs),
                                         ' (picked %s)' % picked[0] if picked else ''))
                for f in fs:
                    print('    ' + describe(f))
            for e in r.get('errors', []):
                print('%s: ERROR %s' % (r['name'], e))
        return 0
    units, found, errors = write_report(records, scope)
    print('%d faces, %d units, %d findings (%s), %d card errors' % (
        len(records), units, len(found), ', '.join('%s %d' % kv for kv in Counter(f['code'] for _, _, f in found).most_common()) or 'none',
        len(errors)))
    print('Wrote tests/roundtrip/report.md, findings.json')
    return 0


if __name__ == '__main__':
    sys.exit(main())
