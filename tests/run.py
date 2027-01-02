#!/usr/bin/env python3
"""Regression runner for the Layer Inspector.

    python3 tests/run.py                    Check every fixture in tests/fixtures/
    python3 tests/run.py NAME [NAME ...]    Check only fixtures whose filename contains NAME
    python3 tests/run.py --update [NAME]    Re-record expected results (after an intended change)
    python3 tests/run.py --add BOARD.json [--name "Title"] [--notes "Why this matters"]
                                            Turn a board downloaded from the site into a fixture
    python3 tests/run.py --build RECIPE.json [RECIPE.json ...]
                                            Build fixtures from recipes (card names + setup steps)

A recipe is { name, notes, steps, asserts }. Steps are documented in tests/harness.js.
With "live": true its asserts are also checked on the board its steps leave, played again on every
run and never saved (a restore reads every card afresh, which hides what a live action forgot).
Asserts are the hand-written facts the fixture exists to protect, checked on every run:
    { "perm": "Grizzly Bears", "final": { "power": 3, "toughness": 3 } }
        (with "of": "player_1", that player's, where two players control one of the name)
    { "effect": { "source": "Glorious Anthem", "layer": "7c", "type": "modify_pt" } }
    { "order": { "4": ["Conversion", "Blood Moon"] } }
    { "triggerCondition": { "perm": "Reaper of Night B", "trigger": 0 }, "is": false }
        (what the site's fire-time check says now of a trigger's "if [condition],": true, false,
        or null when it does not read it; a false one fires nothing)
    { "targetCandidates": { "perm": "Snakeskin Veil" }, "are": ["Grizzly Bears"] }
        (the permanents a spell's or fired ability's single / multi-target picker lists, by name,
        in any order, or null for no such picker; the picker is the site's only check on what can be targeted. A text with a
        target per sentence has one picker per target: { "perm": "Rally Maneuver", "kind":
        "slotted", "slot": 1 }, slots 0-based. Two modes of a modal spell picked together have a
        picker per mode, { "kind": "modal", "mode": 2 }, and a mode of up to N targets one per
        target, { "kind": "modal", "mode": 3, "pick": 1 }, both 0-based. Each of the "up to N"
        pickers of a multi picker: { "kind": "multi", "pick": 1 }, 0-based. An Aura on the
        battlefield has the picker it is attached with: { "perm": "Pacifism" }, as has an Equipment
        with no Equip line: { "perm": "Bloodthirsty Blade" }. An Equipment's
        Equip / Reconfigure / Fortify pop-up has a list per such ability, { "perm": "Robe of the
        Archmagi", "kind": "equip", "equip": 1 }, 0-based in text order; empty when blocked. A
        copy card's copy picker: { "kind": "copy" } (a graveyard or exile copy's by card name); the
        reference picker ("choose…": Belligerent Yearling, Goblin War Cry's chosen creature):
        { "kind": "ref" }; soulbond's "Paired with" list: { "kind": "pair" }; the player picker of "target player / target
        opponent gains control of", of "creatures target opponent controls …" and of an "Enchant
        player / opponent" Aura, and the "As this enters, choose a player / an opponent" box:
        { "kind": "players" }, by player name; what a card with mutate may go onto: { "kind": "mutate" }; the text-change pop-up's
        target list ("Change the text of target …": Sleight of Mind): { "kind": "text" };
        who may activate an ability any player or only opponents may, and whether the site asks:
        { "perm": "Oft-Nabbed Goat", "kind": "activators", "ability": 0, "ask": false } (a fire
        step's "by": "p2" is the answer); the graveyard cards a "target … card in your graveyard
        gains flashback" lists: { "kind": "zoneCard" }, by name)
    { "zoneCard": { "name": "Regal Bunnicorn", "zone": "graveyard" }, "final": { "power": 1 },
      "cdaAbilities": ["This card's power and toughness are each equal to …"] }
        (a graveyard / exile / command-zone card as the Details pop-up evaluates it, "you" being
        its owner; "owner": "player_1" picks one owner's copy; both keys after it are optional)
    { "cdaAbilities": "Changeling Outcast", "are": ["Changeling"] }
        (a permanent's lines the inspector labels as characteristic-defining abilities)
    { "triggers": "Themberchaud", "include": ["He gains flying until end of turn."] }
        (the triggers a permanent's Trigger buttons offer, by the text each fires; "are" for the
        whole list in any order. A fired ability's saved text is replayed as it is, so only this
        assert catches a trigger the site stops offering)
    { "activated": "Koma, Cosmos Serpent", "are": ["…"] }
        (likewise the activated abilities its Activate buttons offer; a modal one by each mode's text)
    { "changes": { "perm": "Grizzly Bears", "layer": "6", "source": "Levitation" }, "include": ["…"] }
        (the lines the inspector shows under that effect on that permanent; "are" for all of them)
    { "playerCantGet": "Player 1", "are": ["poison"] }
        (which of poison and experience the game-state panel refuses that player: Solemnity, Melira)
    { "costUnpaid": "Pili-Pala (activated)", "by": "Blossombind" }
        (a fired ability whose {Q} cost could not be paid, and what stopped it; "by": null when it was)
    { "ended": "Seasinger (activated)", "says": ["Ended: Seasinger became untapped."], "over": true }
  the row's note on an Aura or Equipment that was picked but not attached (null: no note):
    { "stateBased": "Bonesplitter", "are": ["falls off"] }     (what the state-based actions ask of it: legend, world, role, toughness, loyalty, saga, aura-unattached, falls off)
    { "against": "Tatterkite", "act": "counter", "what": "+1/+1", "says": "it can't have counters put on it: Tatterkite" }
                                                               (what the rules say against something done by hand, which the site does all the same: cards-against.js; no "says": nothing)
    { "notAttached": "Cloud, Ex-SOLDIER (trigger)", "says": "Not attached: Cloud, Ex-SOLDIER has protection from artifacts." }
        (what its row says of a "for as long as …" effect that is over; "over": the row is dimmed)
    { "choices": "Clone", "chosen": { "creature type": "Elf" }, "note": "", "level": null }
        (the choice boxes on a permanent's row with what is chosen, null when nothing is; what the row
        says a copy never chose; and its Class level, null when it is no Class. Each key is optional)
    { "asks": "Scotty, Miracle Worker", "are": ["It is a main phase"] }
        (what its row asks with Yes / No, in order, in the words its text has now)
    { "rows": ["Grizzly Bears"] }     (all there is in the timestamp list, by name in any order)
    { "manaValue": "Exsanguinate", "is": 7 }                      (as it is now: X counts on the stack)
    { "counterKinds": "Frankenstein's Monster", "are": ["+2/+0", "+1/+1", "+0/+2"] }
        (the kinds of counter its text names, which the Counters pop-up offers first)
    { "analyzed": "Garruk's Uprising", "are": [["triggered"], ["static", "6: Gains trample"], ["triggered"]] }
        (what the Analyze pop-up says, a list for each line of the card: what kind of ability it is, and what it does in which layer)
    { "textBox": "Shivan Dragon", "are": ["Flying | Vigilance | Haste", "{R}: This creature gets +1/+0 until end of turn."] }
                                               the paragraphs of its text box in order, keywords of one line split by " | " (cards-textbox.js)
    { "said": "Grizzly Bears", "layer": "6", "are": ["Equipped creature gets +1/+1 and has trample and lifelink."] }
        (the sentences the opened layer shows for what changed it there, each once, in order; null for one said in the site's own words)
    { "modes": "Akroma's Will", "most": "1-2", "on": [0] }
        (how few and how many modes the Modes pop-up lets one choose now, "0-5 {P}" where they have costs, "1-any" with no limit known; and
        the modes picked, 0-based, one that is picked twice twice)
    { "conditional": "Clone", "lines": { "As long as you control three": false } }
        (every line of a permanent the inspector treats as conditional, by how it starts, and whether
        its condition is met; none may be among its abilities too)
A recipe may carry "knownFailure": "reason" to mark an open bug whose asserts do not hold
yet; it is reported but does not fail the run, and is flagged once it starts passing.
Matching is partial: only the keys given are compared. Use { "$includes": [...] } or
{ "$excludes": [...] } in place of a list to test membership.

Card data comes from Scryfall's oracle-cards bulk file, cached outside the repo at
~/Library/Caches/layer-inspector/oracle-cards.jsonl.gz, falling back to cards already
embedded in existing fixtures.

Exit code is 0 when everything passes, 1 otherwise.

The engine and parser run headlessly through tests/harness.js, using Node if it is
installed and macOS's built-in JavaScriptCore shell otherwise.
"""
import argparse
import gzip
import json
import os
import re
import shutil
import subprocess
import sys
import tempfile
from concurrent.futures import ThreadPoolExecutor
import time

import names     # tests/names.py: no top-level name twice across the site's scripts
import rules     # tests/rules.py: checks every subtype list
import subtypes  # tests/subtypes.py: updates them from Scryfall's data

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
FIXTURES = os.path.join(ROOT, 'tests', 'fixtures')
JSC = '/System/Library/Frameworks/JavaScriptCore.framework/Versions/A/Helpers/jsc'


def engine_cmd():
    node = shutil.which('node')
    if node:
        return [node, 'tests/harness.js']
    if os.path.exists(JSC):
        return [JSC, 'tests/harness.js', '--']
    sys.exit('No JavaScript engine found (need Node, or macOS jsc at %s).' % JSC)


def rules_engine():
    return engine_cmd()[0]


def app_scripts():
    """Every non-UI script from index.html, in load order: the rules code works without the page."""
    html = open(os.path.join(ROOT, 'index.html'), encoding='utf-8').read()
    srcs = re.findall(r'<script src="([^"?]+)', html)
    return [s for s in srcs if not s.startswith('ui-')]


def run_harness(paths, build=False):
    """Returns {path: {'actual': ...} | {'error': ...}}."""
    with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False) as f:
        json.dump(app_scripts(), f)
        scripts_file = f.name
    results = {}

    def one(part):
        proc = subprocess.run(engine_cmd() + [scripts_file] + (['--build'] if build else []) + part, cwd=ROOT,
                              capture_output=True, text=True)
        for line in proc.stdout.splitlines():
            if line.startswith('@@RESULT '):
                r = json.loads(line[len('@@RESULT '):])
                results[r['path']] = r
        for p in part:
            if p not in results:
                # The engine died before reaching this fixture (e.g. a syntax error in an app file).
                tail = (proc.stderr or proc.stdout or '').strip().splitlines()[-8:]
                results[p] = {'path': p, 'error': 'Harness crashed:\n' + '\n'.join(tail)}

    # (Several engines at once: each board is restored on its own, so their order is nothing to the results.)
    n = min(4, os.cpu_count() or 1, 1 + len(paths) // 50)
    try:
        with ThreadPoolExecutor(n) as pool:
            list(pool.map(one, [paths[i::n] for i in range(n)]))
    finally:
        os.unlink(scripts_file)
    return results


def diff(expected, actual, path=''):
    """List of human-readable differences between two JSON values."""
    if type(expected) is not type(actual):
        return ['%s: expected %s, got %s' % (path or '(root)', short(expected), short(actual))]
    if isinstance(expected, dict):
        out = []
        for k in sorted(set(expected) | set(actual)):
            sub = '%s.%s' % (path, k) if path else str(k)
            if k not in actual:
                out.append('%s: missing (expected %s)' % (sub, short(expected[k])))
            elif k not in expected:
                out.append('%s: unexpected %s' % (sub, short(actual[k])))
            else:
                out += diff(expected[k], actual[k], sub)
        return out
    if isinstance(expected, list):
        # Label list entries by their name where they have one, so a diff reads
        # "permanents[Grizzly Bears].final.power" rather than "permanents[3]...".
        out = []
        if len(expected) != len(actual):
            out.append('%s: expected %d entries, got %d' % (path, len(expected), len(actual)))
        for i, (e, a) in enumerate(zip(expected, actual)):
            label = e.get('perm') or e.get('source') if isinstance(e, dict) else None
            out += diff(e, a, '%s[%s]' % (path, label if label else i))
        return out
    if expected != actual:
        return ['%s: expected %s, got %s' % (path, short(expected), short(actual))]
    return []


def short(v, limit=160):
    s = json.dumps(v, ensure_ascii=False)
    return s if len(s) <= limit else s[:limit] + '...'


def slugify(name):
    return re.sub(r'[^a-z0-9]+', '-', name.lower()).strip('-')


def module_check():
    """layer-engine.mjs, used as another project would (tests/module.js): nothing, or what went wrong."""
    if not os.path.exists(JSC):
        return []
    r = subprocess.run([JSC, '-m', 'tests/module.js'], cwd=ROOT, capture_output=True, text=True)
    return [] if r.stdout.startswith('OK') else ['layer-engine.mjs: ' + (r.stdout + r.stderr).strip()[:600]]


def fixture_paths(filters):
    if not os.path.isdir(FIXTURES):
        return []
    names = sorted(n for n in os.listdir(FIXTURES) if n.endswith('.json'))
    if filters:
        names = [n for n in names if any(f.lower() in n.lower() for f in filters)]
    return [os.path.join('tests', 'fixtures', n) for n in names]


def write_fixture(path, fx):
    with open(os.path.join(ROOT, path), 'w', encoding='utf-8') as f:
        json.dump(fx, f, ensure_ascii=False, indent=1)
        f.write('\n')


CARD_CACHE = os.path.expanduser('~/Library/Caches/layer-inspector/oracle-cards.jsonl.gz')
if not os.path.exists(CARD_CACHE):   # the copy kept in the repo
    CARD_CACHE = os.path.join(ROOT, 'tests', 'cards', 'oracle-cards.jsonl.gz')
_card_index = None


def card_index():
    """name -> Scryfall card object. Bulk file wins; fixture-embedded cards fill gaps."""
    global _card_index
    if _card_index is not None:
        return _card_index
    idx = {}

    def walk(v):
        if isinstance(v, dict):
            if 'oracle_id' in v and 'name' in v and 'type_line' in v:
                idx.setdefault(v['name'], v)
            for x in v.values():
                walk(x)
        elif isinstance(v, list):
            for x in v:
                walk(x)

    for p in fixture_paths([]):
        walk(json.load(open(os.path.join(ROOT, p), encoding='utf-8')).get('board'))
    if os.path.exists(CARD_CACHE):
        # One Scryfall card object per line. Tokens share names with real cards
        # (and with each other), so real cards win and tokens only fill gaps.
        with gzip.open(CARD_CACHE, 'rt', encoding='utf-8') as f:
            cards = [json.loads(line) for line in f if line.strip()]
        cards.sort(key=lambda c: c.get('layout') in ('token', 'double_faced_token', 'emblem', 'art_series'))
        seen = set()
        for c in cards:
            names = [c['name']]
            # Let "Front Name" find "Front Name // Back Name".
            if ' // ' in c['name']:
                names.append(c['name'].split(' // ')[0])
            for n in names:
                if n not in seen:
                    seen.add(n)
                    idx[n] = c
    _card_index = idx
    return idx


CATALOG_FILE = os.path.join(ROOT, 'tests', 'type-catalog.json')
_CATEGORY = {'Land': 'landTypes', 'Creature': 'creatureTypes', 'Artifact': 'artifactTypes',
             'Enchantment': 'enchantmentTypes', 'Planeswalker': 'planeswalkerTypes',
             'Instant': 'spellTypes', 'Sorcery': 'spellTypes', 'Battle': 'battleTypes'}


def cmd_catalog(allow_removals=False):
    """Rebuild tests/type-catalog.json from the bulk card file.

    The site fills TypeCatalog from Scryfall's catalog endpoints at startup and the parser
    behaves differently until it has. The harness loads this file instead. Subtypes are
    taken first from type lines that name exactly one subtype-bearing card type, so each
    lands in an unambiguous category; what is left on mixed creature lines is a creature type.

    It stands in for the parser's vocabulary on the site (TypeCatalog.init): CR 205.3's
    lists, and for creatures also the silver-bordered types Scryfall's catalog carries. It is
    not what "all creature types" or "every land type" gives. Afterwards every subtype list
    is first rewritten from Scryfall's data (tests/subtypes.py) and then checked (tests/rules.py)."""
    if not os.path.exists(CARD_CACHE):
        sys.exit('No card data at %s' % CARD_CACHE)
    # First the site's lists, from Scryfall's data (tests/subtypes.py); this file follows them.
    meta = os.path.join(os.path.dirname(CARD_CACHE), 'bulk-meta.json')
    problems, notes, changed = subtypes.update(rules_engine(), CARD_CACHE, meta, allow_removals)
    if report_rules(problems, notes):
        sys.exit(1)
    cat = {v: set() for v in _CATEGORY.values()}
    mixed = []   # subtype words from type lines naming several card types ("Artifact Creature — Golem")
    today = time.strftime('%Y-%m-%d')
    phrases = sorted((t for t in rules.site(rules_engine())['official']['creature'] if ' ' in t), key=len, reverse=True)
    subtype_word = re.compile(''.join(r'%s(?=\s|$)|' % re.escape(t) for t in phrases) + r'\S+')
    with gzip.open(CARD_CACHE, 'rt', encoding='utf-8') as f:
        for line in f:
            if not line.strip():
                continue
            c = json.loads(line)
            if c.get('layout') == 'art_series':
                continue
            if c.get('set_type') == 'memorabilia':
                continue
            legal = any(v in ('legal', 'restricted') for v in (c.get('legalities') or {}).values())
            token = c.get('layout') in ('token', 'double_faced_token') or 'Token' in (c.get('type_line') or '').split()
            unreleased = (c.get('released_at') or '') > today
            if not (legal or token or unreleased):
                continue
            for face in (c.get('type_line') or '').split(' // '):
                if ' — ' not in face:
                    continue
                left, right = face.split(' — ', 1)
                words = left.split()
                if 'Kindred' in words or 'Tribal' in words:
                    continue
                cats = {_CATEGORY[w] for w in words if w in _CATEGORY}
                subs = subtype_word.findall(right)
                if len(cats) == 1:
                    cat[cats.pop()].update(subs)
                elif 'creatureTypes' in cats:
                    mixed.append(subs)
    # A subtype that only ever appears beside Creature plus another type (Golem, Thopter,
    # Dalek) is a creature type unless a single-type line already placed it elsewhere.
    placed = set().union(*cat.values())
    for words in mixed:
        cat['creatureTypes'].update(w for w in words if w not in placed)
    used = rules.site(rules_engine())
    cat['creatureTypes'].update(used['official']['creature'])
    # Every other card type's vocabulary is the rules' list, as on the site (TypeCatalog.init).
    for kind in rules.SCRYFALL:
        if kind != 'creature':
            cat[kind + 'Types'] = set(used['official'][kind])
    with open(CATALOG_FILE, 'w', encoding='utf-8') as f:
        json.dump({k: sorted(v) for k, v in sorted(cat.items())}, f, ensure_ascii=False, indent=0)
        f.write('\n')
    print('Wrote tests/type-catalog.json: ' + ', '.join('%d %s' % (len(v), k) for k, v in sorted(cat.items())))
    if changed:
        record_changed_types(changed)
    bad = report_rules(*rules.check(rules_engine()))
    print('Subtype lists: ' + ('%d problem%s' % (bad, '' if bad == 1 else 's') if bad else "updated from Scryfall's data, all checks pass"))
    if bad:
        sys.exit(1)


def record_changed_types(changed):
    """A changeling's recorded subtypes list every type, so each update would fail its fixtures.
    A fixture is re-recorded here only if nothing differs but those types in subtype lists and
    its asserts still hold; any other difference is left to fail."""
    def without(o, key=None):
        if isinstance(o, dict):
            return {k: without(v, k) for k, v in o.items()}
        if isinstance(o, list):
            return [without(v) for v in o if not (key == 'subtypes' and isinstance(v, str) and v in changed)]
        return o

    paths = fixture_paths([])
    results, n = run_harness(paths), 0
    for p in paths:
        fx, r = json.load(open(os.path.join(ROOT, p), encoding='utf-8')), results[p]
        if 'error' in r or fx.get('knownFailure') or not diff(fx.get('expected'), r['actual']):
            continue
        if diff(without(fx.get('expected')), without(r['actual'])):
            continue
        if failures(fx.get('asserts'), r):
            continue
        fx['expected'] = r['actual']
        write_fixture(p, fx)
        n += 1
    print('Re-recorded %d fixtures that differed only by the changed types' % n)


def report_rules(problems, notes):
    for p in problems:
        print('RULES  ' + p)
    for n in notes:
        print('NOTE   ' + n)
    return len(problems)


def cmd_rules(path=None):
    """An optional second opinion on the lists Scryfall's data gave: the current rules."""
    problems, notes, reached = rules.refresh(path)
    found, more = rules.check(rules_engine())
    bad = report_rules(problems + found, notes + more)
    print('Subtype lists: ' + ('%d problem%s' % (bad, '' if bad == 1 else 's') if bad else 'agree with the current rules' if reached
                               else 'agree with the saved rules, but the current rules were not checked'))
    if bad or not reached:
        sys.exit(1)


def cmd_card(names):
    """Print the oracle text of each named card (for writing recipes without a browser)."""
    idx = card_index()
    for n in names:
        c = idx.get(n)
        if not c:
            close = [k for k in idx if n.lower() in k.lower()][:8]
            print('%s: not found%s' % (n, ' (did you mean: %s)' % '; '.join(close) if close else ''))
            continue
        for face in c.get('card_faces') or [c]:
            pt = ' %s/%s' % (face['power'], face['toughness']) if 'power' in face else ''
            print('%s %s | %s%s | colors %s\n    %s' % (face['name'], face.get('mana_cost', ''), face.get('type_line', ''), pt,
                  ''.join(face.get('colors', c.get('colors', []))) or '-', (face.get('oracle_text') or '').replace('\n', '\n    ')))


def recipe_card_names(recipe):
    names = []
    for step in recipe.get('steps', []):
        if 'add' in step:
            names.append(step['add'])
        for a in step.get('call', []):
            if isinstance(a, str) and a.startswith('card:'):
                names.append(a[5:])
    return names


def matches(spec, value):
    """Partial match: dict specs compare only their own keys."""
    if isinstance(spec, dict):
        if '$includes' in spec or '$excludes' in spec:
            if not isinstance(value, list):
                return False
            return (all(x in value for x in spec.get('$includes', []))
                    and not any(x in value for x in spec.get('$excludes', [])))
        # A list the summary leaves out because it is empty (traits) excludes everything.
        def absent_ok(v):
            return isinstance(v, dict) and '$excludes' in v and '$includes' not in v
        return isinstance(value, dict) and all(
            (absent_ok(v) and value.get(k) is None) or (k in value and matches(v, value[k])) for k, v in spec.items())
    return spec == value


def check_asserts(asserts, actual, trigger_conditions=(), target_candidates=(), zone_cards=(), cda_abilities=(), change_logs=(), player_counter_stops=(), unpaid_costs=None, ended_durations=None, choice_rows=None, attach_notes=None, state_based=None, analyzed=(), rows=(), against=(), mana_values=(), text_boxes=(), counter_kinds=()):
    """List of failure messages for a fixture's hand-written asserts."""
    out = []
    for a in asserts or []:
        if 'zoneCard' in a:
            found = [z for z in zone_cards or [] if matches(a['zoneCard'], z)]
            if not found:
                out.append('assert: no zone card matching %s' % short(a['zoneCard']))
                continue
            z = found[0]
            if 'final' in a and not matches(a['final'], z['final']):
                out.append('assert on zone card %s: expected %s, got %s' % (
                    short(a['zoneCard']), short(a['final']), short({k: z['final'].get(k) for k in a['final']})))
            if 'cdaAbilities' in a and sorted(z['cdaAbilities']) != sorted(a['cdaAbilities']):
                out.append('assert on zone card %s CDA lines: expected %s, got %s' % (
                    short(a['zoneCard']), short(a['cdaAbilities']), short(z['cdaAbilities'])))
            continue
        if 'cdaAbilities' in a:
            found = [c for c in cda_abilities or [] if c['perm'] == a['cdaAbilities']]
            if not found:
                out.append('assert: no permanent named %s' % a['cdaAbilities'])
            elif sorted(found[0]['abilities']) != sorted(a.get('are') or []):
                out.append('assert on %s CDA lines: expected %s, got %s' % (
                    a['cdaAbilities'], short(sorted(a.get('are') or [])), short(found[0]['abilities'])))
            continue
        for kind in [k for k in ('triggers', 'activated') if k in a]:
            found = [c for c in cda_abilities or [] if c['perm'] == a[kind]]
            if not found:
                out.append('assert: no permanent named %s' % a[kind])
            else:
                got = found[0].get(kind) or []
                if ('are' in a and sorted(got) != sorted(a['are'])) or \
                        any(t not in got for t in a.get('include') or []):
                    out.append('assert on %s %s: expected %s, got %s' % (
                        a[kind], kind, short(a.get('are', a.get('include'))), short(got)))
        if 'triggers' in a or 'activated' in a:
            continue
        if 'targetCandidates' in a:
            found = [c for c in target_candidates or [] if matches(a['targetCandidates'], c)]
            if a.get('are', []) is None:   # ("are": null: there is no such picker.)
                if found: out.append('assert: %s has a picker: %s' % (short(a['targetCandidates']), short(found[0]['candidates'])))
            elif not found:
                out.append('assert: no target picker matching %s' % short(a['targetCandidates']))
            elif sorted(found[0]['candidates']) != sorted(a.get('are') or []):
                out.append('assert on %s picker: expected %s, got %s' % (
                    short(a['targetCandidates']), short(sorted(a.get('are') or [])), short(found[0]['candidates'])))
            continue
        if 'playerCantGet' in a:
            found = [c for c in player_counter_stops or [] if c['player'] == a['playerCantGet']]
            got = found[0]['kinds'] if found else None
            if got is None or sorted(got) != sorted(a.get('are') or []):
                out.append("assert on counters %s can't get: expected %s, got %s" % (a['playerCantGet'], short(a.get('are')), short(got)))
            continue
        if 'costUnpaid' in a:
            got = next((c['by'] for c in unpaid_costs or [] if c['perm'] == a['costUnpaid']), None)
            if got != a.get('by'):
                out.append('assert on unpaid cost of %s: expected %s, got %s' % (a['costUnpaid'], short(a.get('by')), short(got)))
            continue
        if 'notAttached' in a:
            got = next((n['note'] for n in attach_notes or [] if n['perm'] == a['notAttached']), None)
            if got != a.get('says'):
                out.append('assert on the not-attached note of %s: expected %s, got %s' % (a['notAttached'], short(a.get('says')), short(got)))
            continue
        if 'manaValue' in a:
            got = dict(mana_values or []).get(a['manaValue'])
            if got != a['is']:
                out.append('assert on the mana value of %s: expected %s, got %s' % (a['manaValue'], a['is'], got))
            continue
        if 'counterKinds' in a:
            got = dict(counter_kinds or []).get(a['counterKinds'])
            if got != a['are']:
                out.append('assert on the counters %s names: expected %s, got %s' % (a['counterKinds'], short(a['are']), short(got)))
            continue
        if 'against' in a:
            got = next((c['says'] for c in against or [] if (c['perm'], c['act'], c.get('what')) == (a['against'], a['act'], a.get('what'))), None)
            if got != a.get('says', ''):
                out.append('assert on what the rules say against "%s" on %s: expected %s, got %s' % (a['act'], a['against'], short(a.get('says', '')), short(got)))
            continue
        if 'stateBased' in a:
            got = next((c['asks'] for c in state_based or [] if c['perm'] == a['stateBased']), [])
            if got != a.get('are'):
                out.append('assert on state-based actions on %s: expected %s, got %s' % (a['stateBased'], short(a.get('are')), short(got)))
            continue
        if 'ended' in a:
            got = next((c for c in ended_durations or [] if c['perm'] == a['ended']), None) or {'lines': [], 'over': False}
            if got['lines'] != a.get('says', []) or got['over'] != a.get('over', got['over']):
                out.append('assert on ended durations of %s: expected %s, got %s' % (a['ended'], short(a), short(got)))
            continue
        if 'choices' in a:
            got = next((c for c in choice_rows or [] if c['perm'] == a['choices']), None) or {}
            if any(got.get(k) != a[k] for k in ('chosen', 'note', 'level') if k in a):
                out.append('assert on choices of %s: expected %s, got %s' % (a['choices'], short(a), short(got)))
            continue
        if 'modes' in a:
            got = (next((c for c in choice_rows or [] if c['perm'] == a['modes']), None) or {}).get('modes') or {}
            if any(got.get(k) != a[k] for k in ('most', 'on') if k in a):
                out.append('assert on the modes of %s: expected %s, got %s' % (a['modes'], short(a), short(got)))
            continue
        if 'said' in a:
            got = list(dict.fromkeys(c.get('words') for c in change_logs or [] if c['perm'] == a['said'] and c['layer'] == a['layer']))
            if got != a.get('are'):
                out.append('assert on what layer %s of %s says: expected %s, got %s' % (a['layer'], a['said'], short(a.get('are')), short(got)))
            continue
        if 'rows' in a:
            got = rows or []
            if sorted(got) != sorted(a['rows']):
                out.append('assert on what is there: expected %s, got %s' % (short(a['rows']), short(got)))
            continue
        if 'textBox' in a:
            got = next((c['are'] for c in text_boxes or [] if c['perm'] == a['textBox']), None)
            if got != a.get('are'):
                out.append('assert on the text box of %s: expected %s, got %s' % (a['textBox'], a.get('are'), got))
            continue
        if 'analyzed' in a:
            got = next((c['lines'] for c in analyzed or [] if c['perm'] == a['analyzed']), None)
            if got != a.get('are'):
                out.append('assert on what Analyze says of %s: expected %s, got %s' % (a['analyzed'], a.get('are'), got))
            continue
        if 'asks' in a:
            got = (next((c for c in choice_rows or [] if c['perm'] == a['asks']), None) or {}).get('asks')
            if got != a.get('are'):
                out.append('assert on what the row of %s asks: expected %s, got %s' % (a['asks'], short(a.get('are')), short(got)))
            continue
        if 'conditional' in a:
            got = (next((c for c in choice_rows or [] if c['perm'] == a['conditional']), None) or {}).get('conditional') or []
            want = a.get('lines') or {}
            if len(got) != len(want) or any(c['listed'] or not any(str(c['text']).startswith(k) and c['met'] is v for k, v in want.items()) for c in got):
                out.append('assert on conditional lines of %s: expected %s, got %s' % (a['conditional'], short(want), short(got)))
            continue
        if 'changes' in a:
            found = [c for c in change_logs or [] if matches(a['changes'], c)]
            got = [t for c in found for t in c['changes']]
            if any(t not in got for t in a.get('include') or []) or ('are' in a and got != a['are']):
                out.append('assert on changes %s: expected %s, got %s' % (short(a['changes']), short(a.get('are', a.get('include'))), short(got)))
            continue
        if 'triggerCondition' in a:
            found = [c for c in trigger_conditions or [] if matches(a['triggerCondition'], c)]
            if not found:
                out.append('assert: no trigger opening "if" matching %s' % short(a['triggerCondition']))
            elif found[0]['result'] != a.get('is'):
                out.append('assert on %s: expected %s, got %s (condition "%s")' % (
                    short(a['triggerCondition']), short(a.get('is')), short(found[0]['result']), found[0]['condition']))
            continue
        if 'perm' in a:
            found = [p for p in actual['permanents'] if p['perm'] == a['perm'] and ('of' not in a or p['final'].get('controller') == a['of'])]
            if not found:
                out.append('assert: no permanent named %s' % a['perm'])
                continue
            spec = {k: v for k, v in a.items() if k not in ('perm', 'of')}
            if not matches(spec, found[0]):
                got = {k: found[0].get(k) for k in spec}
                if 'final' in spec and isinstance(found[0].get('final'), dict):
                    got['final'] = {k: found[0]['final'].get(k) for k in spec['final']}
                out.append('assert on %s: expected %s, got %s' % (a['perm'], short(spec), short(got)))
        elif 'effect' in a:
            if not any(matches(a['effect'], e) for e in actual['effects']):
                out.append('assert: no parsed effect matching %s' % short(a['effect']))
        elif 'noEffect' in a:
            if any(matches(a['noEffect'], e) for e in actual['effects']):
                out.append('assert: found an effect that should not exist: %s' % short(a['noEffect']))
        elif 'order' in a:
            if not matches(a['order'], actual['order']):
                got = {k: actual['order'].get(k) for k in a['order']}
                out.append('assert on order: expected %s, got %s' % (short(a['order']), short(got)))
        else:
            out.append('assert: unrecognised form %s' % short(a))
    return out


def failures(asserts, r):
    """check_asserts on a fixture's result, and for a "live" recipe on the board as its steps leave it, never saved."""
    def of(r):
        return check_asserts(asserts, r['actual'], r.get('triggerConditions'), r.get('targetCandidates'), r.get('zoneCards'), r.get('cdaAbilities'), r.get('changeLogs'), r.get('playerCounterStops'), r.get('unpaidCosts'), r.get('endedDurations'), r.get('choiceRows'), r.get('attachNotes'), r.get('stateBased'), r.get('analyzed'), r.get('rows'), r.get('against'), r.get('manaValues'), r.get('textBoxes'), r.get('counterKinds'))
    return of(r) + ['live, before any save: ' + p for p in (of(r['live']) if r.get('live') else [])]


def cmd_build(recipe_paths):
    os.makedirs(FIXTURES, exist_ok=True)
    idx = card_index()
    failed = 0
    for rp in recipe_paths:
        recipe = json.load(open(rp, encoding='utf-8'))
        name = recipe['name']
        missing = [n for n in recipe_card_names(recipe) if n not in idx]
        if missing:
            failed += 1
            print('SKIP   %s: no card data for %s' % (name, ', '.join(sorted(set(missing)))))
            continue
        rel = os.path.join('tests', 'fixtures', slugify(name) + '.json')
        with tempfile.NamedTemporaryFile('w', suffix='.json', delete=False) as f:
            json.dump({'recipe': recipe, 'cards': {n: idx[n] for n in recipe_card_names(recipe)}}, f)
            tmp = f.name
        try:
            r = run_harness([tmp], build=True)[tmp]
        finally:
            os.unlink(tmp)
        if 'error' in r:
            failed += 1
            print('ERROR  %s\n       %s' % (name, r['error'].replace('\n', '\n       ')))
            continue
        problems = failures(recipe.get('asserts'), r)
        fx = {'name': name, 'notes': recipe.get('notes', ''), 'recipe': {'steps': recipe.get('steps', [])},
              'asserts': recipe.get('asserts', []), 'board': r['board'], 'expected': r['actual']}
        if recipe.get('live'):
            fx['live'] = {n: idx[n] for n in recipe_card_names(recipe)}
        if recipe.get('knownFailure'):
            fx['knownFailure'] = recipe['knownFailure']
        write_fixture(rel, fx)
        if problems and recipe.get('knownFailure'):
            print('BUILT, KNOWN FAILURE  %s  (%s)' % (name, rel))
        elif problems:
            failed += 1
            print('BUILT, ASSERTS FAIL  %s  (%s)' % (name, rel))
            for d in problems:
                print('       ' + d)
        else:
            print('BUILT  %s  (%s, %d asserts hold)' % (name, rel, len(recipe.get('asserts', []))))
    sys.exit(1 if failed else 0)


def cmd_add(board_path, name, notes):
    board = json.load(open(board_path, encoding='utf-8'))
    board = board.get('board', board)
    name = name or os.path.splitext(os.path.basename(board_path))[0]
    os.makedirs(FIXTURES, exist_ok=True)
    rel = os.path.join('tests', 'fixtures', slugify(name) + '.json')
    if os.path.exists(os.path.join(ROOT, rel)):
        sys.exit('Fixture already exists: %s' % rel)
    write_fixture(rel, {'name': name, 'notes': notes or '', 'board': board, 'expected': None})
    r = run_harness([rel])[rel]
    if 'error' in r:
        os.unlink(os.path.join(ROOT, rel))
        sys.exit('Could not evaluate that board:\n' + r['error'])
    write_fixture(rel, {'name': name, 'notes': notes or '', 'board': board, 'expected': r['actual']})
    print('Added %s (%d permanents, %d effects).' % (rel, len(r['actual']['permanents']), len(r['actual']['effects'])))
    print('Recorded what the engine produces today. Check it is correct before relying on it.')


def main():
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    ap.add_argument('filters', nargs='*')
    ap.add_argument('--update', action='store_true')
    ap.add_argument('--add', metavar='BOARD.json')
    ap.add_argument('--build', action='store_true')
    ap.add_argument('--card', action='store_true', help='Print oracle text for the named cards')
    ap.add_argument('--catalog', action='store_true', help="Update every subtype list from Scryfall's data and rebuild tests/type-catalog.json")
    ap.add_argument('--allow-removals', action='store_true', help='With --catalog: let the update drop a type')
    ap.add_argument('--rules', nargs='?', const='', metavar='RULES.txt',
                    help="Optional second opinion: compare the subtype lists with the current Comprehensive Rules")
    ap.add_argument('--name')
    ap.add_argument('--notes')
    args = ap.parse_args()

    if args.add:
        return cmd_add(args.add, args.name, args.notes)
    if args.rules is not None:
        return cmd_rules(args.rules or None)
    if args.catalog:
        return cmd_catalog(args.allow_removals)
    if args.card:
        return cmd_card(args.filters)
    if args.build:
        return cmd_build(args.filters)

    # A full run also holds every subtype list to the rules (tests/rules.py).
    rules_failed = report_rules(*rules.check(rules_engine())) if not args.filters else 0
    twice = names.check() + module_check() if not args.filters else []
    for line in twice:
        print('FAIL   ' + line)
    paths = fixture_paths(args.filters)
    if not paths:
        sys.exit('No fixtures matched.')
    results = run_harness(paths)

    passed = failed = updated = known = 0
    for p in paths:
        fx = json.load(open(os.path.join(ROOT, p), encoding='utf-8'))
        r = results[p]
        label = fx.get('name') or os.path.basename(p)
        if 'error' in r:
            failed += 1
            print('ERROR  %s\n       %s' % (label, r['error'].replace('\n', '\n       ')))
            continue
        problems = failures(fx.get('asserts'), r)
        if r.get('shared'):
            problems = list(problems) + ['Not the same board after ' + r['shared']]
        if fx.get('knownFailure'):
            # An open bug with its fixture already written. Reported, but does not fail the
            # run, so the suite stays usable as a gate while the bug is waiting to be fixed.
            if problems:
                known += 1
                print('KNOWN  %s\n       %s' % (label, fx['knownFailure']))
            else:
                failed += 1
                print('FIXED? %s  (%s)\n       Asserts now hold. Remove "knownFailure" from the recipe and rebuild.' % (label, p))
            continue
        if problems:
            # Asserts are hand-written facts; --update never papers over them.
            failed += 1
            print('FAIL   %s  (%s)' % (label, p))
            for d in problems:
                print('       ' + d)
            continue
        diffs = diff(fx.get('expected'), r['actual'])
        if not diffs:
            passed += 1
            continue
        if args.update:
            fx['expected'] = r['actual']
            write_fixture(p, fx)
            updated += 1
            print('UPDATED %s (%d differences)' % (label, len(diffs)))
            continue
        failed += 1
        print('FAIL   %s  (%s)' % (label, p))
        for d in diffs[:25]:
            print('       ' + d)
        if len(diffs) > 25:
            print('       ... and %d more' % (len(diffs) - 25))

    summary = '%d passed, %d failed' % (passed, failed)
    if known:
        summary += ', %d known failures' % known
    if updated:
        summary += ', %d updated' % updated
    if not args.filters:
        summary += ', subtype lists ' + ('DO NOT match CR 205 (%d problems)' % rules_failed if rules_failed else 'match Scryfall and CR 205')
        summary += ', %d name%s given twice' % (len(twice), '' if len(twice) == 1 else 's') if twice else ''
    print(summary)
    sys.exit(1 if failed or rules_failed or twice else 0)


if __name__ == '__main__':
    main()
