"""No two scripts of the site may give a top-level name twice.

The scripts share one set of names, so of two functions called alike the one loaded later
silently replaces the other. The headless tests load no ui-* file but ui-helpers.js, so they
cannot see a ui function replacing one the engine or the parser calls: on 2026-12-23
`_counterHolder` did that, and every card with a condition about counters stopped the page
while every test passed. tests/run.py calls check() on every full run.
"""
import os
import re

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DECLARED = re.compile(r'^(?:async\s+)?(?:function\s*\*?|class|var|let|const)\s+([A-Za-z_$][\w$]*)', re.M)
UNPACKED = re.compile(r'^(?:var|let|const)\s*[\[{]([^\]}]*)[\]}]\s*=', re.M)


def names_of(text):
    """[(name, line number)] of what a script declares outside every function (written from column 0)."""
    found = [(m.group(1), m.start()) for m in DECLARED.finditer(text)]
    for m in UNPACKED.finditer(text):
        found += [(re.split(r'\s*[:=]\s*', part.strip())[-1], m.start()) for part in m.group(1).split(',') if part.strip()]
    return [(name, text.count('\n', 0, at) + 1) for name, at in found]


def check(root=ROOT):
    """The names given twice, one sentence each."""
    html = open(os.path.join(root, 'index.html'), encoding='utf-8').read()
    places = {}
    for src in re.findall(r'<script src="([^"?:]+\.js)', html):
        text = open(os.path.join(root, src), encoding='utf-8').read()
        for name, line in names_of(text):
            places.setdefault(name, []).append('%s:%d' % (src, line))
    return ['%s is declared %d times, the last one replaces the others on the page: %s' % (name, len(at), ', '.join(at))
            for name, at in sorted(places.items()) if len(at) > 1]
