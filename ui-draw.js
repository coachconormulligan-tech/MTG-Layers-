/* ui-draw.js — puts newly written HTML on the page by changing only what is different.

   The panels are written whole after every change (renderAll). Replacing them whole with innerHTML made each press a
   jolt: images started again, a button was a new button before its color could change, a tapped card jumped instead of
   turning, and the focus was lost. drawInto leaves the page exactly as innerHTML would, but keeps every element that
   is still there, so transitions run and nothing blinks.
   Whatever is added to a panel after it is written goes in `ready` (it gets the new HTML before it is compared), and a
   listener goes in an attribute or is bound once an element: elements now outlive a drawing. */

/* [KEY: DRAW] */
function drawInto(el, html, ready) {
  const t = document.createElement('template');   // (inert: no image loads and no handler runs in it)
  t.innerHTML = html;
  if (ready) ready(t.content);
  _drawChildren(el, t.content);
}

/* The card, row or layer an element stands for: it is found again by this wherever it has moved to. */
function _drawKey(n) {
  if (n.dataset.id || n.dataset.layer) return n.dataset.id || n.dataset.layer;
  return /^bf-(attach|mutate)/.test(n.classList[0] || '') ? n.querySelector('[data-id]')?.dataset.id || '' : '';
}

function _drawKind(n) {
  if (n.nodeType !== 1) return '#' + n.nodeType;
  const cls = n.classList[0] || '';
  // (Another picture is another element, but for a card's own: that one keeps the old face until the new one is there.)
  const src = n.localName === 'img' && cls !== 'bf-card-img' ? n.getAttribute('src') : '';
  return `${n.localName}.${cls}|${_drawKey(n)}|${src}`;
}

/* Undo gives every permanent a new id: a card is then known by its name. */
function _drawTwin(n) {
  if (n.nodeType !== 1 || !_drawKey(n)) return '';
  const img = /^bf-(card$|attach|mutate)/.test(n.classList[0] || '') && n.querySelector('.bf-card-img');
  return img ? n.classList[0] + '|' + img.alt : '';
}

function _drawChildren(live, next) {
  const was = [...live.childNodes], now = [...next.childNodes];
  const a = was.map(_drawKind), b = now.map(_drawKind), kept = new Array(now.length).fill(null);
  const left = new Set(was);
  const keep = (i, j) => { kept[j] = was[i]; left.delete(was[i]); };
  let from = 0, ea = a.length, eb = b.length;
  while (from < ea && from < eb && a[from] === b[from]) keep(from, from++);
  while (ea > from && eb > from && a[ea - 1] === b[eb - 1]) keep(--ea, --eb);
  // Between what is the same at both ends: the longest run in the same order (skipped where that would be slow)
  const n = ea - from, m = eb - from;
  if (n && m && n * m < 200000) {
    const len = Array.from({ length: n + 1 }, () => new Uint16Array(m + 1));
    for (let i = n - 1; i >= 0; i--) for (let j = m - 1; j >= 0; j--) {
      len[i][j] = a[from + i] === b[from + j] ? len[i + 1][j + 1] + 1 : Math.max(len[i + 1][j], len[i][j + 1]);
    }
    for (let i = 0, j = 0; i < n && j < m;) {
      if (a[from + i] === b[from + j]) keep(from + i++, from + j++);
      else if (len[i + 1][j] >= len[i][j + 1]) i++; else j++;
    }
  }
  // What has a name of its own and changed places is moved
  const find = (name) => {
    const there = new Map();
    for (const el of left) { const k = name(el); if (k && !there.has(k)) there.set(k, el); }
    now.forEach((el, j) => {
      const same = !kept[j] && there.get(name(el));
      if (same && left.delete(same)) kept[j] = same;
    });
  };
  if (left.size) find(el => el.nodeType === 1 && _drawKey(el) ? _drawKind(el) : '');
  if (left.size) find(_drawTwin);

  left.forEach(el => el.remove());
  let at = live.firstChild;
  now.forEach((el, j) => {
    let node = kept[j];
    if (node) _drawNode(node, el);
    else { _sealLive(el); node = _drawReuse(el); }
    if (node === at) at = at.nextSibling; else live.insertBefore(node, at);
  });
}

/* A card that goes under another one, or comes out from there, is still the same card: its picture would blink if it were made again. */
let _drawPool = null;   // the cards of the grid by id, while it is drawn
function _drawReuse(node) {
  if (!_drawPool || node.nodeType !== 1) return node;
  const take = (card) => {
    const live = _drawPool.get(card.dataset.id);
    if (!live) return card;
    _drawPool.delete(card.dataset.id);
    if (card.parentNode && card !== node) card.replaceWith(live);
    _drawNode(live, card);
    return live;
  };
  if (node.matches('.bf-card[data-id]')) return take(node);
  node.querySelectorAll('.bf-card[data-id]').forEach(take);
  return node;
}

function _drawAttributes(live, next) {
  for (const { name } of [...live.attributes]) if (!next.hasAttribute(name)) live.removeAttribute(name);
  for (const { name, value } of next.attributes) if (live.getAttribute(name) !== value) live.setAttribute(name, value);
}

function _drawNode(live, next) {
  if (live.nodeType !== 1) { if (live.data !== next.data) live.data = next.data; return; }
  if (next.classList.contains('bf-live')) { _drawLive(live, next); return; }
  _drawAttributes(live, next);
  _drawChildren(live, next);
  // A field shows what the new HTML says, whatever was typed or picked in it since
  if (live.localName === 'input') {
    if (live.type === 'checkbox' || live.type === 'radio') live.checked = next.hasAttribute('checked');
    else if (live.value !== (next.getAttribute('value') || '')) live.value = next.getAttribute('value') || '';
  } else if (live.localName === 'textarea') {
    live.value = live.defaultValue;
  } else if (live.localName === 'select') {
    const options = [...live.options], on = options.findLastIndex(o => o.hasAttribute('selected'));
    const at = on >= 0 ? on : options.findIndex(o => !o.disabled);
    if (live.selectedIndex !== at) live.selectedIndex = at;
  }
}

/* The live text of a card is worked on after it is written (ui-live-bg.js: placed, sized, given the card's own background), so it
   is compared with what was written, not with what is there. Where only the words changed, only the words do. */
function _shell(el) { return el.cloneNode(false).outerHTML; }
function _sealLive(node) {
  if (node.nodeType !== 1) return;
  const boxes = node.classList.contains('bf-live') ? [node] : node.querySelectorAll('.bf-live');
  boxes.forEach(box => { box._written = { shell: _shell(box), parts: [...box.children].map(p => ({ shell: _shell(p), html: p.innerHTML })) }; });
}
function _drawLive(live, next) {
  const was = live._written;
  _sealLive(next);
  const now = live._written = next._written;
  const same = was && was.shell === now.shell && was.parts.length === now.parts.length && was.parts.every((p, i) => p.shell === now.parts[i].shell);
  if (same) {
    now.parts.forEach((p, i) => {
      if (p.html === was.parts[i].html) return;
      live.children[i].innerHTML = p.html;
      live._fitted = 0;
    });
    return;
  }
  _drawAttributes(live, next);
  live.replaceChildren(...next.childNodes);
  live._fitted = 0;
}
/* [END: DRAW] */

/* [KEY: GLIDE]
   The cards of a grid: one that has to make room or close a gap slides there, and a new one fades in. Not when another zone or
   player is opened (`place` changes), nor for the card just let go of, which is where the hand left it. */
let _glideNot = null;
function drawCards(grid, html, place) {
  _drawPool = new Map([...grid.querySelectorAll('.bf-card[data-id]')].map(c => [c.dataset.id, c]));
  const turned = grid._place && grid._place !== place;
  try { keepCardFocus(grid, () => _drawCards(grid, html, place)); } finally { _drawPool = null; }
  if (turned) boardTurned();
}

function _drawCards(grid, html, place) {
  const still = grid._place !== place || !grid.animate || cardDragOn() || matchMedia('(prefers-reduced-motion: reduce)').matches;
  grid._place = place;
  const not = _glideNot;
  _glideNot = null;
  if (still) { drawInto(grid, html, nameCards); return; }
  const cards = () => [...grid.children].filter(el => _drawKey(el));
  const from = new Map();
  for (const el of cards()) {
    // (From where it is on the screen, if it is still on its way.)
    const on = el._glide && el._glide.playState === 'running' ? getComputedStyle(el).translate.split(' ').map(parseFloat) : [];
    const spot = [el.offsetLeft + (on[0] || 0), el.offsetTop + (on[1] || 0)];
    from.set(el, spot);
    el.querySelectorAll('[data-id]').forEach(c => from.set(c.dataset.id, spot));
    from.set(_drawKey(el), spot);
  }
  drawInto(grid, html, nameCards);
  const moves = cards().map(el => {
    const was = from.get(el) || from.get(_drawKey(el));
    return { el, was, dx: was ? was[0] - el.offsetLeft : 0, dy: was ? was[1] - el.offsetTop : 0 };
  });
  for (const { el, was, dx, dy } of moves) {
    if (el._glide) { el._glide.cancel(); el._glide = null; }
    if (!was) el.animate([{ opacity: 0 }, { opacity: 1 }], { duration: 160, easing: 'ease-out' });
    else if ((Math.abs(dx) > 1 || Math.abs(dy) > 1) && _drawKey(el) !== not) {
      el._glide = el.animate([{ translate: `${dx}px ${dy}px` }, { translate: '0px 0px' }], { duration: 240, easing: 'cubic-bezier(.2, .8, .2, 1)' });
    }
  }
}
/* [END: GLIDE] */
