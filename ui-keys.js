/* ui-keys.js — the keyboard and the screen reader: what opens over the board takes the focus, keeps it and gives it back,
   and the cards of the board are one stop with the arrow keys between them. */

/* [KEY: FOCUS]
   Every pop-up (a .modal-overlay on the body) and the menu, however it is made. On what lies on top the focus goes round; when that is gone it
   goes back to where it was before, underneath. */
const _overlays = [];         // what is open, bottom to top: { el, last: what had the focus in it, at: which of its fields and buttons that was }
let _boardFocus = null;       // what last had it outside of them
const FOCUSABLE = 'a[href], button, input:not([type="hidden"]), select, textarea, [tabindex]';

function _focusableIn(el) {
  return [...el.querySelectorAll(FOCUSABLE)].filter(x => x.tabIndex >= 0 && !x.disabled && x.checkVisibility({ visibilityProperty: true }));
}
const _overlayShows = (el) => el.isConnected && (el.id === 'card-menu' || (el.classList.contains('modal-overlay') && getComputedStyle(el).display !== 'none'));
const _overlayBox = (el) => el.id === 'card-menu' ? el : el.firstElementChild || el;

function _nameOverlay(el) {
  const box = _overlayBox(el), title = box.querySelector('h2, h3, .card-menu-title');
  if (el.id !== 'card-menu') { box.setAttribute('role', 'dialog'); box.setAttribute('aria-modal', 'true'); }
  box.tabIndex = -1;
  if (title) box.setAttribute('aria-label', title.textContent.trim());
}

function _syncOverlays() {
  const showing = [...document.querySelectorAll('body > .modal-overlay, body > #card-menu')].filter(_overlayShows);
  let closed = false;
  for (let i = _overlays.length - 1; i >= 0; i--) if (!showing.includes(_overlays[i].el)) { _overlays.splice(i, 1); closed = true; }
  const at = document.activeElement, lost = !at || at === document.body || !at.checkVisibility() || !!at.closest('.modal-overlay, .card-menu');
  for (const el of showing) {
    if (!_overlays.some(o => o.el === el)) _overlays.push({ el, last: null, at: -1 });
    if (_overlayBox(el).tabIndex !== -1 || !_overlayBox(el).hasAttribute('tabindex')) _nameOverlay(el);
  }
  const top = _overlays[_overlays.length - 1];
  if (top) {
    // (One that wrote itself anew after a press has another button in that place.)
    if (!top.el.contains(at)) (top.last && top.last.isConnected ? top.last : _focusableIn(top.el)[top.at] || _overlayBox(top.el)).focus({ preventScroll: true });
  } else if (closed && lost && _boardFocus && _boardFocus.isConnected && !(isPhoneLayout() && _boardFocus.matches('input, textarea'))) {
    _boardFocus.focus({ preventScroll: true });       // (not into a field on a phone: its keyboard would come up)
  }
}

document.addEventListener('focusin', (e) => {
  const over = _overlays.find(o => o.el.contains(e.target));
  if (over) { over.last = e.target; over.at = _focusableIn(over.el).indexOf(e.target); }
  else if (!e.target.closest('.modal-overlay, .card-menu')) _boardFocus = e.target;
  const card = e.target.closest('#battlefield .bf-card[data-id]');
  if (card === e.target) _setCardStop(card);
});

document.addEventListener('DOMContentLoaded', () => {
  // (Some pop-ups are kept and only hidden: their style is watched too.)
  const inside = new MutationObserver(_syncOverlays);
  const also = (n) => { watch.observe(n, { attributes: true, attributeFilter: ['style', 'class'] }); inside.observe(n, { childList: true, subtree: true }); };
  const watch = new MutationObserver((changes) => {
    changes.forEach(c => c.addedNodes.forEach(n => { if (n.nodeType === 1 && n.classList.contains('modal-overlay')) also(n); }));
    _syncOverlays();
  });
  watch.observe(document.body, { childList: true });
  document.querySelectorAll('.modal-overlay').forEach(also);
});

document.addEventListener('keydown', (e) => {
  const top = _overlays[_overlays.length - 1];
  if (!top || document.getElementById('tour-overlay')) return;
  const done = () => { e.preventDefault(); e.stopImmediatePropagation(); };
  if (e.key === 'Tab') {
    const all = _focusableIn(top.el), at = all.indexOf(document.activeElement);
    if (!all.length) { done(); return; }
    if (at < 0 || at === (e.shiftKey ? 0 : all.length - 1)) { done(); all[e.shiftKey ? all.length - 1 : 0].focus(); }
    return;
  }
  if (top.el.id !== 'card-menu') return;
  const at = document.activeElement, field = at.matches('input:not([type="range"]), select, textarea');
  const parent = at.closest('.card-menu-parent');
  if (parent && (e.key === 'ArrowRight' || e.key === 'ArrowLeft')) {
    if ((e.key === 'ArrowRight') !== parent.parentElement.classList.contains('open')) _cardMenuToggleGroup(parent);
    done();
    return;
  }
  if (field || !['ArrowDown', 'ArrowUp', 'Home', 'End'].includes(e.key)) return;
  done();
  const all = _focusableIn(top.el), i = all.indexOf(at);
  const to = e.key === 'Home' ? 0 : e.key === 'End' ? all.length - 1 : e.key === 'ArrowDown' ? (i + 1) % all.length : (i <= 0 ? all.length : i) - 1;
  if (all[to]) all[to].focus();
}, true);

/* Enter or Space on something that is pressed like a button and is none. */
document.addEventListener('keydown', (e) => {
  if (e.defaultPrevented || (e.key !== 'Enter' && e.key !== ' ')) return;
  const el = e.target;
  if (!el.matches || !el.matches('[role="button"][tabindex]:not(button), .bf-card[tabindex]')) return;
  e.preventDefault();
  const r = el.getBoundingClientRect();
  el.dispatchEvent(new MouseEvent('click', { bubbles: true, cancelable: true, view: window, clientX: r.left + r.width / 2, clientY: r.top + Math.min(r.height / 2, 60) }));
});
/* [END: FOCUS] */

/* [KEY: CARD-KEYS]
   The cards of the grid: one of them is reached with Tab (the last one that had the focus, else the chosen one, else the first), the others with the arrows.
   Enter is a press, the menu key or Shift+F10 opens the menu. */
let _cardStop = '';           // the data-id of that one

function _setCardStop(card) {
  _cardStop = card.dataset.id;
  document.querySelectorAll('#battlefield .bf-card[tabindex="0"]').forEach(c => { if (c !== card) c.tabIndex = -1; });
  card.tabIndex = 0;
}

/* What a card is called: its name now, its power and toughness, and what is done to it. */
function _cardWords(id) {
  const ref = zoneRef(id);
  if (ref) return ref.entry && ref.entry.isFaceDown ? 'Face-down card' : ref.card ? ref.card.name : 'Card';
  const p = Battlefield.getPermById(id), fs = Battlefield.getAllFinalStates().get(id);
  if (!p) return 'Card';
  const words = [_stateName(fs, p)];
  if (fs && !p.isManualEffect && !p.isSpell && (fs.types || []).includes('Creature')) words.push(`${fs.power}/${fs.toughness}`);
  for (const [on, word] of [[p.tapped, 'tapped'], [p.phasedOut, 'phased out'], [(p.traits || []).includes('Attacking'), 'attacking'], [(p.traits || []).includes('Blocking'), 'blocking']]) if (on) words.push(word);
  return words.join(', ');
}

/* The new HTML of the grid, before it is drawn (drawInto). */
function nameCards(html) {
  const cards = [...html.querySelectorAll('.bf-card[data-id]')];
  const ids = cards.map(c => c.dataset.id), chosen = cards.find(c => c.classList.contains('bf-card-selected'));
  const stop = ids.includes(_cardStop) ? _cardStop : chosen ? chosen.dataset.id : ids[0];
  for (const c of cards) {
    // (A button may hold no list or button of its own.)
    c.setAttribute('role', c.querySelector('select, button, input') ? 'group' : 'button');
    c.setAttribute('tabindex', c.dataset.id === stop ? '0' : '-1');
    c.setAttribute('aria-label', _cardWords(c.dataset.id));
    if (c.classList.contains('bf-card-selected')) c.setAttribute('aria-current', 'true');
  }
}

/* Draws the grid; when the card with the focus is gone, the one next in line has it. */
function keepCardFocus(grid, draw) {
  const had = document.activeElement && document.activeElement.closest('#battlefield .bf-card[data-id]');
  const at = had ? [...grid.querySelectorAll('.bf-card[data-id]')].indexOf(had) : -1;
  draw();
  if (!had) return;
  if (had.isConnected) {
    // (A card moved in the page, under what it now carries, lets go of the focus.)
    if (document.activeElement === document.body && !_overlays.length) had.focus({ preventScroll: true });
    if (had === document.activeElement) _setCardStop(had);
    return;
  }
  const cards = [...grid.querySelectorAll('.bf-card[data-id]')], next = cards[Math.min(at, cards.length - 1)];
  _boardFocus = next || null;
  if (next && !_overlays.length) next.focus({ preventScroll: true });
}

document.addEventListener('keydown', (e) => {
  const card = e.target.matches && e.target.matches('#battlefield .bf-card[data-id]') && e.target;
  if (!card || e.defaultPrevented || e.ctrlKey || e.metaKey || e.altKey) return;
  const middle = (c) => { const r = c.getBoundingClientRect(); return [r.left + r.width / 2, r.top + r.height / 2, r.height]; };
  if (e.key === 'ContextMenu' || (e.key === 'F10' && e.shiftKey)) {
    e.preventDefault();
    const [x, y] = middle(card);
    openCardMenu({ clientX: x, clientY: y, preventDefault() {}, stopPropagation() {} }, card.dataset.id);
    return;
  }
  const cards = [...document.querySelectorAll('#battlefield .bf-card[data-id]')], i = cards.indexOf(card);
  let to = { ArrowRight: cards[i + 1], ArrowLeft: cards[i - 1], Home: cards[0], End: cards[cards.length - 1] }[e.key];
  if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
    // The nearest card in the next row that way.
    const [x, y] = middle(card), way = e.key === 'ArrowDown' ? 1 : -1;
    const that = cards.map(c => [c, ...middle(c)]).filter(m => (m[2] - y) * way > 20);
    const row = Math.min(...that.map(m => (m[2] - y) * way));
    to = that.filter(m => (m[2] - y) * way < row + 40).sort((a, b) => Math.abs(a[1] - x) - Math.abs(b[1] - x)).map(m => m[0])[0];
  } else if (!['ArrowRight', 'ArrowLeft', 'Home', 'End'].includes(e.key)) return;
  e.preventDefault();
  if (!to) return;
  to.focus({ preventScroll: true });
  if (isPhoneLayout()) bringToCard(to); else to.scrollIntoView({ block: 'nearest' });
});
/* [END: CARD-KEYS] */

/* What a message at the foot says is read out too (_showSBAToast): the region is there from the start, or nothing is read. */
function sayAloud(text) {
  const el = document.getElementById('said-aloud');
  if (!el) return;
  el.textContent = '';
  setTimeout(() => { el.textContent = text; }, 60);
}
