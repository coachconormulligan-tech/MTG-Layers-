#!/usr/bin/env python3
# -*- coding: utf-8 -*-
"""Draws a symbol of _generate_icons.py as with a pen: `ink(svg fragment, bow)` gives one SVG path.

Hand drawn as a style, never as a flaw. Every line is clean and what is symmetrical stays so; the flair
is in edges that sweep in between sharp points, strokes that taper, and woodcut strokes on the side away from the light
(upper left). `bow` is how much a straight edge sweeps: 1 for what grows, burns or flies, 0 for what is built (a brick).
The shapes are laid on a sheet of pixels, and what is white there is traced and written as curves."""
import math, re
import xml.etree.ElementTree as ET
import numpy as np
from PIL import Image, ImageDraw

PX = 10                 # pixels a unit while drawing
N = 100 * PX

# ---- SVG shapes to points
_TOK = re.compile(r'([MmLlHhVvCcSsQqTtAaZz])|(-?(?:\d+\.?\d*|\.\d+)(?:e-?\d+)?)')
def _arc(p, a, b, phi, large, sweep, q):
    if a == 0 or b == 0 or p == q: return [q]
    c, s_ = math.cos(math.radians(phi)), math.sin(math.radians(phi))
    dx, dy = (p[0] - q[0]) / 2, (p[1] - q[1]) / 2
    x, y = c * dx + s_ * dy, -s_ * dx + c * dy
    lam = x * x / a / a + y * y / b / b
    if lam > 1: a *= math.sqrt(lam); b *= math.sqrt(lam)
    m = max(0, (a * a * b * b - a * a * y * y - b * b * x * x) / (a * a * y * y + b * b * x * x)) ** .5 * (-1 if large == sweep else 1)
    cx, cy = m * a * y / b, -m * b * x / a
    X, Y = c * cx - s_ * cy + (p[0] + q[0]) / 2, s_ * cx + c * cy + (p[1] + q[1]) / 2
    t0 = math.atan2((y - cy) / b, (x - cx) / a); t1 = math.atan2((-y - cy) / b, (-x - cx) / a)
    d = t1 - t0
    if sweep and d < 0: d += 2 * math.pi
    if not sweep and d > 0: d -= 2 * math.pi
    n = max(6, int(abs(d) * 10))
    return [(X + a * math.cos(t0 + d * i / n) * c - b * math.sin(t0 + d * i / n) * s_, Y + a * math.cos(t0 + d * i / n) * s_ + b * math.sin(t0 + d * i / n) * c) for i in range(1, n + 1)]

def _path(d):
    """A path as [(points, closed, straight)]: straight[i] says whether the way from point i to the next is a line."""
    toks = [m.group(0) for m in _TOK.finditer(d)]
    subs, cur, st, p, start, i, cmd, ctrl = [], [], [], (0, 0), (0, 0), 0, None, None
    def num():
        nonlocal i
        i += 1; return float(toks[i - 1])
    def end(closed):
        nonlocal cur, st
        if len(cur) > 1: subs.append((cur, closed, st + [True]))
        cur, st = [], []
    while i < len(toks):
        if toks[i].isalpha(): cmd = toks[i]; i += 1
        rel, C = cmd.islower(), cmd.upper()
        ox, oy = p if rel else (0, 0)
        if C == 'Z': end(True); p = start; continue
        if C == 'M':
            end(False); p = (num() + ox, num() + oy); start = p; cur = [p]; cmd = 'l' if rel else 'L'; ctrl = None; continue
        if not cur: cur = [p]
        if C in 'LHV':
            q = (num() + ox, num() + oy) if C == 'L' else (num() + ox, p[1]) if C == 'H' else (p[0], num() + oy)
            if q != p: cur.append(q); st.append(True)
            ctrl = None
        elif C == 'A':
            a, b, phi, la, sw = num(), num(), num(), int(num()), int(num()); q = (num() + ox, num() + oy)
            for z in _arc(p, a, b, phi, la, sw, q): cur.append(z); st.append(False)
            ctrl = None
        else:
            two = lambda: (num() + ox, num() + oy)
            back = lambda k: (2 * p[0] - ctrl[1][0], 2 * p[1] - ctrl[1][1]) if ctrl and ctrl[0] == k else p
            if C == 'C': a, b, q = two(), two(), two(); ctrl = ('C', b)
            elif C == 'S': a = back('C'); b, q = two(), two(); ctrl = ('C', b)
            else:
                m = two() if C == 'Q' else back('Q'); q = two(); ctrl = ('Q', m)
                a = (p[0] + 2 / 3 * (m[0] - p[0]), p[1] + 2 / 3 * (m[1] - p[1])); b = (q[0] + 2 / 3 * (m[0] - q[0]), q[1] + 2 / 3 * (m[1] - q[1]))
            n = 14
            for j in range(1, n + 1):
                u = j / n; v = 1 - u
                cur.append(tuple(v ** 3 * p[k] + 3 * v * v * u * a[k] + 3 * v * u * u * b[k] + u ** 3 * q[k] for k in (0, 1))); st.append(False)
        p = q
    end(False)
    return subs

def _num(el, k, d=0): return float(el.get(k, d))
def _shapes(el, m=np.eye(3)):
    """(points, closed, straight, fill, stroke, width, evenodd, group) of every shape, its transforms applied."""
    tag = el.tag.split('}')[-1]
    for name, args in re.findall(r'(\w+)\(([^)]*)\)', el.get('transform', '')):
        a = [float(x) for x in re.split(r'[ ,]+', args.strip())]
        if name == 'translate': q = [[1, 0, a[0]], [0, 1, a[1] if len(a) > 1 else 0], [0, 0, 1]]
        elif name == 'scale': q = [[a[0], 0, 0], [0, a[-1], 0], [0, 0, 1]]
        elif name == 'matrix': q = [[a[0], a[2], a[4]], [a[1], a[3], a[5]], [0, 0, 1]]
        else:
            c, s_ = math.cos(math.radians(a[0])), math.sin(math.radians(a[0])); x, y = a[1:] or (0, 0)
            q = [[c, -s_, x - c * x + s_ * y], [s_, c, y - s_ * x - c * y], [0, 0, 1]]
        m = m @ np.array(q, float)
    if tag in ('g', 'svg'):
        for ch in el: yield from _shapes(ch, m)
        return
    if tag == 'path': subs = _path(el.get('d'))
    elif tag == 'polygon':
        v = [float(x) for x in re.split(r'[ ,]+', el.get('points').strip())]; p = list(zip(v[::2], v[1::2])); subs = [(p, True, [True] * len(p))]
    elif tag == 'rect':
        x, y, w, h, q = (_num(el, k) for k in ('x', 'y', 'width', 'height', 'rx')); q = min(q, w / 2, h / 2)
        subs = _path(f'M{x + q} {y} H{x + w - q} A{q} {q} 0 0 1 {x + w} {y + q} V{y + h - q} A{q} {q} 0 0 1 {x + w - q} {y + h} H{x + q} A{q} {q} 0 0 1 {x} {y + h - q} V{y + q} A{q} {q} 0 0 1 {x + q} {y} Z' if q else f'M{x} {y} H{x + w} V{y + h} H{x} Z')
    else:
        x, y = _num(el, 'cx'), _num(el, 'cy'); a, b = (_num(el, 'r'),) * 2 if tag == 'circle' else (_num(el, 'rx'), _num(el, 'ry'))
        p = [(x + a * math.cos(j * math.pi / 30), y + b * math.sin(j * math.pi / 30)) for j in range(60)]; subs = [(p, True, [False] * 60)]
    z = math.sqrt(abs(np.linalg.det(m[:2, :2])))
    group = object()
    for p, closed, st in subs:
        p = np.array(p) @ m[:2, :2].T + m[:2, 2]
        yield p, closed, st, el.get('fill', '#000'), el.get('stroke', 'none'), _num(el, 'stroke-width', 1) * z, el.get('fill-rule') == 'evenodd', group

# ---- the hand
def _bow(p, closed, st, much):
    """The outline with its straight edges bowed in, a long one more."""
    n = len(p); area = 0
    for i in range(n): a, b = p[i], p[(i + 1) % n]; area += a[0] * b[1] - a[1] * b[0]
    side = 1 if area > 0 else -1
    thick = abs(area) / (sum(math.hypot(*(p[(i + 1) % n] - p[i])) for i in range(n)) or 1)      # (a blade stays a blade)
    out = []
    for i in range(n if closed else n - 1):
        a, b = p[i], p[(i + 1) % n]; d = b - a; L = math.hypot(*d)
        if not st[i] or L < 5 or not much: out.append(a); continue
        h = min(3.4, L * .075, thick * .2) * much
        nrm = np.array([-d[1], d[0]]) / L * side * h
        k = max(4, int(L / 2))
        for j in range(k):
            u = j / k
            out.append(a + d * u + nrm * math.sin(u * math.pi) ** 1.3)
    if not closed: out.append(p[-1])
    return np.array(out)

def _dense(p, closed, step=.5):
    if closed: p = np.vstack([p, p[:1]])
    d = np.hypot(*np.diff(p, axis=0).T); keep = np.r_[True, d > 1e-6]; p = p[keep]; s_ = np.r_[0, np.cumsum(d[d > 1e-6])]
    if len(p) < 2: return p, 0
    u = np.linspace(0, s_[-1], max(3, int(s_[-1] / step)))
    return np.c_[np.interp(u, s_, p[:, 0]), np.interp(u, s_, p[:, 1])], s_[-1]

def _stroke(draw, p, closed, w, colour, taper):
    p, L = _dense(p, closed)
    if L < .4: return
    u = np.linspace(0, 1, len(p))
    q = np.ones(len(p))
    if not closed and taper:                                                          # thin at the ends
        e = np.minimum(u, 1 - u) * L / max(4, min(L * .42, w * 2.6))
        thin = .42 if colour else .16
        q = q * (thin + (1.12 - thin) * np.sin(np.clip(e, 0, 1) * math.pi / 2))
    for (x, y), h in zip(p * PX, w * q / 2 * PX): draw.ellipse([x - h, y - h, x + h, y + h], fill=colour)

def _fill(sheet, polys, evenodd, colour):
    """Fills shapes that belong together: each other one a hole where they turn the other way, or where they lie over each other."""
    acc = np.zeros((N, N), np.int8)
    for p in polys:
        im = Image.new('1', (N, N)); ImageDraw.Draw(im).polygon([tuple(q) for q in p * PX], fill=1)
        area = np.sum(p[:, 0] * np.roll(p[:, 1], -1) - np.roll(p[:, 0], -1) * p[:, 1])
        acc += np.asarray(im).astype(np.int8) * (1 if evenodd or area > 0 else -1)
    on = acc % 2 != 0 if evenodd else acc != 0
    sheet.paste(colour, mask=Image.fromarray((on * 255).astype(np.uint8)))

def _blur(a, units):
    """Near enough a Gaussian: three running means each way."""
    k = max(1, int(round(units * PX * 1.0))); a = a.astype(np.float64); w = 2 * k + 1 if k > 1 else 3; h = w // 2
    for _ in range(3):
        for ax in (0, 1):
            c = np.cumsum(np.pad(a, [(h + 1, h) if x == ax else (0, 0) for x in (0, 1)], mode='edge'), axis=ax)
            a = (c[w:] - c[:-w] if ax == 0 else c[:, w:] - c[:, :-w]) / w
    return a
def _shade(on, much=1):
    """Woodcut strokes, as polygons: each starts just inside an outer edge that lies away from the light (the edge
    itself stays whole) and runs to a point, long and short by turns, and only where the white behind it is broad enough to stay bold."""
    back = Image.fromarray(np.pad(on, 1).astype(np.uint8) * 255).copy(); ImageDraw.floodfill(back, (0, 0), 128); out_ = np.asarray(back)[1:-1, 1:-1] == 128
    inner = _blur(on * 1., 1.15) > .985                                               # (clear of every edge)
    soft = _blur(on * 1., 2.2); gy, gx = np.gradient(soft)
    a = math.radians(-128); ux, uy = math.cos(a), math.sin(a)                         # the way a stroke runs in
    vx, vy = -uy, ux
    strokes, gap = [], 3.7
    for i in range(-19, 20):
        s_ = np.arange(-72, 72, .1); x, y = 50 + vx * i * gap - ux * s_, 50 + vy * i * gap - uy * s_
        xi, yi = (x * PX).astype(int), (y * PX).astype(int); ok = (xi >= 0) & (xi < N) & (yi >= 0) & (yi < N)
        w = np.zeros(len(s_), bool); w[ok] = on[yi[ok], xi[ok]]
        for k in np.nonzero(w[:-1] & ~w[1:])[0]:                                      # (s_ runs with the light: white, then not)
            m = min(k + 6, len(s_) - 1)
            if not ok[m] or not out_[yi[m], xi[m]]: continue
            run = 0
            while k - run >= 0 and w[k - run]: run += 1
            run /= 10
            g = np.array([gx[yi[k], xi[k]], gy[yi[k], xi[k]]]); L = math.hypot(*g)
            if L < 1e-5: continue
            lit = -(g[0] * .62 + g[1] * .78) / L; along = (g[0] * ux + g[1] * uy) / L
            if lit < .3 or along < .45 or run < 11: continue
            long_ = min((13, 7.5, 10.5, 6)[i % 4] * min(1, .45 + lit * .6) * much, run * .5)
            free = [q for q in range(18, 34) if k - q >= 0 and inner[yi[k - q], xi[k - q]]]
            if not free: continue
            b0 = k - free[0]; n = 0
            while n < long_ * 10 and b0 - n >= 0 and inner[yi[b0 - n], xi[b0 - n]]: n += 1
            long_ = n / 10
            if long_ < 3.2: continue
            x0, y0 = x[b0], y[b0]; h = min(1.05, .55 + long_ * .05)
            strokes.append((i, x0, y0, [(x0 + ux * long_ * u + vx * h * w_, y0 + uy * long_ * u + vy * h * w_) for u, w_ in
                            ((0, .5), (.1, .95), (.3, 1), (.62, .62), (1, 0), (.62, -.62), (.3, -1), (.1, -.95), (0, -.5))]))
    sets = []                                                                         # one or two alone are a speck, not a shade
    for z in strokes:
        near = [q for q in sets if any(0 < abs(z[0] - w[0]) < 2 and math.hypot(z[1] - w[1], z[2] - w[2]) < 9 for w in q)]
        sets = [q for q in sets if q not in near] + [[z] + [w for q in near for w in q]]
    return [z[3] for q in sets if len(q) > 2 for z in q]

# ---- pixels back to curves
def _contours(a):
    """The lines along which `a` passes through 0, each as closed points (x, y) in units."""
    a = np.pad(a, 1, constant_values=-1.); q = a > 0; H, W_ = a.shape; seg = {}
    code = q[:-1, :-1] * 1 + q[:-1, 1:] * 2 + q[1:, 1:] * 4 + q[1:, :-1] * 8
    def pt(e):
        k, y, x = e
        if k == 0: v = a[y, x] / (a[y, x] - a[y, x + 1]); return x + v, y
        v = a[y, x] / (a[y, x] - a[y + 1, x]); return x, y + v
    for y, x in zip(*np.nonzero((code > 0) & (code < 15))):
        T, R, B, L = (0, y, x), (1, y, x + 1), (0, y + 1, x), (1, y, x)
        for s_, t_ in {1: [(L, T)], 2: [(T, R)], 3: [(L, R)], 4: [(R, B)], 5: [(L, T), (R, B)], 6: [(T, B)], 7: [(L, B)], 8: [(B, L)], 9: [(B, T)],
                       10: [(T, R), (B, L)], 11: [(B, R)], 12: [(R, L)], 13: [(R, T)], 14: [(T, L)]}[int(code[y, x])]: seg[s_] = t_
    out = []
    while seg:
        s_, t_ = seg.popitem(); line = [s_]
        while t_ in seg: line.append(t_); t_ = seg.pop(t_)
        if len(line) > 8: out.append((np.array([pt(e) for e in line]) - .5) * 100 / (H - 2))
    return out

def _fit(p, a, b, out, tol):
    """Cubic curves along p with the directions a and b at its ends (Schneider's way)."""
    n = len(p); d = np.r_[0, np.cumsum(np.hypot(*np.diff(p, axis=0).T))]
    if n < 3: g = d[-1] / 3; out.append((p[0] + a * g, p[-1] + b * g, p[-1])); return
    c = p[-1] - p[0]; L = math.hypot(*c)
    if L > .5 and np.abs((p[:, 0] - p[0, 0]) * c[1] - (p[:, 1] - p[0, 1]) * c[0]).max() / L < tol * 1.2: out.append((None, None, p[-1])); return
    u = d / d[-1]
    for _ in range(4):
        v = 1 - u; b0, b1, b2, b3 = v ** 3, 3 * v * v * u, 3 * v * u * u, u ** 3
        A1, A2 = a[None] * b1[:, None], b[None] * b2[:, None]
        T = p - (p[0][None] * (b0 + b1)[:, None] + p[-1][None] * (b2 + b3)[:, None])
        c11, c12, c22 = (A1 * A1).sum(), (A1 * A2).sum(), (A2 * A2).sum(); x1, x2 = (A1 * T).sum(), (A2 * T).sum()
        det = c11 * c22 - c12 * c12; g = d[-1] / 3
        l1, l2 = ((x1 * c22 - x2 * c12) / det, (c11 * x2 - c12 * x1) / det) if abs(det) > 1e-9 else (g, g)
        if not (g * .1 < l1 < g * 6 and g * .1 < l2 < g * 6): l1 = l2 = g
        P = np.array([p[0], p[0] + a * l1, p[-1] + b * l2, p[-1]])
        z = b0[:, None] * P[0] + b1[:, None] * P[1] + b2[:, None] * P[2] + b3[:, None] * P[3]
        err = np.hypot(*(z - p).T); k = int(err.argmax())
        if err[k] < tol: out.append((P[1], P[2], P[3])); return
        d1 = 3 * ((v * v)[:, None] * (P[1] - P[0]) + (2 * v * u)[:, None] * (P[2] - P[1]) + (u * u)[:, None] * (P[3] - P[2]))
        u = np.clip(u - ((z - p) * d1).sum(1) / np.maximum((d1 * d1).sum(1), 1e-9), 0, 1)
    k = min(max(k, 1), n - 2); c = p[max(0, k - 5)] - p[min(n - 1, k + 5)]; c = c / (math.hypot(*c) or 1)
    _fit(p[:k + 1], a, c, out, tol); _fit(p[k:], -c, b, out, tol)

def _curves(p, tol, digits=1):
    n = len(p); area = .5 * abs(np.sum(p[:, 0] * np.roll(p[:, 1], -1) - np.roll(p[:, 0], -1) * p[:, 1]))
    if area < .9: return ''
    k = 4; a, b = p - np.roll(p, k, 0), np.roll(p, -k, 0) - p
    turn = np.abs(np.arctan2(a[:, 0] * b[:, 1] - a[:, 1] * b[:, 0], (a * b).sum(1)))
    corners = [i for i in range(n) if turn[i] > .8 and turn[i] == max(turn[(i + j) % n] for j in range(-k, k + 1))]
    if not corners: corners = [int(turn.argmax())]
    f_ = lambda q: ' '.join(re.sub(r'\.0$', '', f'{v:.{digits}f}') for v in q)
    out = [f'M{f_(p[corners[0]])}']
    for i, j in zip(corners, corners[1:] + [corners[0] + n]):
        if j <= i: j += n
        q = np.array([p[m % n] for m in range(i, j + 1)])
        if len(q) < 2: continue
        m = min(6, max(1, len(q) // 3)); s_, e_ = q[m] - q[0], q[-1 - m] - q[-1]
        res = []; _fit(q, s_ / (math.hypot(*s_) or 1), e_ / (math.hypot(*e_) or 1), res, tol)
        out += [f'L{f_(c3)}' if c1 is None else f'C{f_(c1)} {f_(c2)} {f_(c3)}' for c1, c2, c3 in res]
    return ''.join(out) + 'Z'

def ink(svg, bow=1, shade=True, tol=.09, digits=1):
    sheet = Image.new('L', (N, N), 0); draw = ImageDraw.Draw(sheet)
    groups = []
    for g in _shapes(ET.fromstring(f'<svg>{svg}</svg>')):
        if groups and groups[-1][-1][-1] is g[-1]: groups[-1].append(g)
        else: groups.append([g])
    for g in groups:
        _, _, _, fill, stroke, w, eo, _ = g[0]
        if fill != 'none': _fill(sheet, [_bow(p, True, list(st) if len(st) == len(p) else list(st) + [True], bow) for p, _, st, *_ in g], eo, 255 if fill == '#fff' else 0)
        if stroke != 'none':
            for p, closed, st, *_ in g: _stroke(draw, np.array(p), closed, w, 255 if stroke == '#fff' else 0, bow > 0 or w < 2.7)
    a = _blur(np.asarray(sheet).astype('f') / 255, .3)                                # corners as a nib leaves them
    if shade:
        cuts = Image.new('L', (N, N), 0); draw = ImageDraw.Draw(cuts)
        for p in _shade(a > .5): draw.polygon([(x * PX, y * PX) for x, y in p], fill=255)
        a = np.minimum(a, 1 - _blur(np.asarray(cuts).astype('f') / 255, .1))
    a = np.asarray(Image.fromarray(a.astype('f')).resize((500, 500), Image.BOX)) - .5
    return ''.join(_curves(p, tol, digits) for p in _contours(a))
