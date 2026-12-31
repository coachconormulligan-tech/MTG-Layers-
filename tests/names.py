"""No two scripts of the site may give a top-level name twice.

The scripts share one set of names, so of two functions called alike the one loaded later
silently replaces the other. The headless tests load no ui-* file, so they
cannot see a ui function replacing one the engine or the parser calls: on 2026-12-23
`_counterHolder` did that, and every card with a condition about counters stopped the page
while every test passed. Nor can they see a control whose handler does not exist: until 2026-12-26
the "Enters as" list of Primal Clay called setChosenForm, which nobody had written, and a choice did
nothing. tests/run.py calls check() on every full run.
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
    # (The controls made from a list of their names, ui-abilities.js.)
    for m in re.finditer(r'^const BOARD_CONTROLS = \[([^\]]*)\]', text, re.M):
        found += [(name, m.start()) for name in re.findall(r"'(\w+)'", m.group(1))]
    return [(name, text.count('\n', 0, at) + 1) for name, at in found]


# A handler written into the HTML, and the function a list drawn by _pickSelectRow calls.
HANDLER = re.compile(r'\bon[a-z]+=(\\?["\'])(.*?)\1')
CALLED = re.compile(r'(?<![.\w$\'"-])([A-Za-z_$][\w$]*)\s*\(')
SETTER = re.compile(r"\b_pickSelectRow\([^\n]*?'([a-z]\w*)', perm")
BUILT_IN = set('if for while switch return function typeof new event parseInt parseFloat Number String'.split())


def missing_handlers(texts):
    """The functions a control on the page calls that no script declares: pressing it does nothing."""
    known = {name for text in texts.values() for name, _ in names_of(text)}
    out = {}
    for src, text in texts.items():
        for m in HANDLER.finditer(text):
            # (A listener's own name in a selector, 'select[onchange*="…"]', is no handler.)
            for call in CALLED.findall(m.group(2).split('${')[0] if m.group(2).startswith('${') else re.sub(r'\$\{[^}]*\}', '', m.group(2))):
                if call not in known and call not in BUILT_IN:
                    out.setdefault(call, '%s:%d' % (src, text.count('\n', 0, m.start()) + 1))
        for m in SETTER.finditer(text):
            if m.group(1) not in known:
                out.setdefault(m.group(1), '%s:%d' % (src, text.count('\n', 0, m.start()) + 1))
    return ['%s is called by a control at %s, but no script declares it' % x for x in sorted(out.items())]


def module_files(root, html):
    """layer-engine.mjs loads the rules scripts itself: they must be those of the page, in its order."""
    listed = re.search(r'FILES = `([^`]*)`', open(os.path.join(root, 'layer-engine.mjs'), encoding='utf-8').read()).group(1).split()
    page = [src[:-3] for src in re.findall(r'<script src="([^"?:]+\.js)', html) if not src.startswith('ui-')]
    return [] if listed == page else ['layer-engine.mjs does not load the scripts index.html does: %s' % ', '.join(sorted(set(listed) ^ set(page)) or ['another order'])]


def check(root=ROOT):
    """The names given twice and the handlers nobody wrote, one sentence each."""
    html = open(os.path.join(root, 'index.html'), encoding='utf-8').read()
    places, texts = {}, {'index.html': html}
    for src in re.findall(r'<script src="([^"?:]+\.js)', html):
        text = open(os.path.join(root, src), encoding='utf-8').read()
        texts[src] = text
        for name, line in names_of(text):
            places.setdefault(name, []).append('%s:%d' % (src, line))
    return module_files(root, html) + missing_handlers(texts) + ['%s is declared %d times, the last one replaces the others on the page: %s' % (name, len(at), ', '.join(at))
            for name, at in sorted(places.items()) if len(at) > 1]
