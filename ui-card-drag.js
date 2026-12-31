/* ui-card-drag.js — a card picked up and held over another.

   With a mouse a card is dragged; a finger holds it a moment first, as a quick one scrolls the page. On a phone a card held still
   opens its menu, and carried on from there it is dragged after all. Over the middle
   of a card it can attach to, mutate with, target or copy, it shows how it would lie there, and letting go does it.
   Over one its lists leave out it does nothing, and letting go says why (whyNotOnto). Over the side of a card, or the middle where neither
   has anything to do with the other, it takes the timestamp before or after it. On a zone's tab it
   goes to that zone, on a player's it targets the player; held there a moment, it opens it.
   Over the zone button the panel of zones opens (ui-zones.js).
   No rule is decided here: what a card may be put on is what its own lists offer (cards-targeting.js, the selects on
   its row in the timestamp list), and the drop does what choosing it there does. */

/* [KEY: CARD-DRAG] */
const _DRAG_HOLD_MS = 280, _MENU_HOLD_MS = 480, _DRAG_TAB_MS = 600, _DRAG_ZONES_MS = 150;
let _drag = null;   // { key, card, x, y, dx, dy, ghost, on: true once picked up, moved, menu: its menu is open, drop: what letting go does, ... }

function cardDragOn() { return !!(_drag && _drag.on); }

function bindCardDrag() {
  const grid = document.getElementById('battlefield');
  // (Always there: Safari only lets a touch be kept from scrolling where such a listener was when it began.)
  grid.addEventListener('touchmove', (e) => { if (cardDragOn() && e.cancelable) e.preventDefault(); }, { passive: false });
  grid.addEventListener('pointerdown', (e) => {
    if (_drag || !e.isPrimary || e.button !== 0 || document.body.classList.contains('bf-picking')) return;
    if (e.target.closest('button, select, input, a, .card-sticker')) return;
    const card = e.target.closest('.bf-card[data-id]');
    if (!card) return;
    const key = card.dataset.id, perm = Battlefield.getPermById(key);
    const phone = isPhoneLayout(), fixed = !!perm && perm.isEmblem;   // (an emblem is held for its menu only)
    if (!zoneRef(key) && !perm || fixed && !phone) return;
    const mouse = e.pointerType === 'mouse';
    const d = _drag = { key, card, id: e.pointerId, x: e.clientX, y: e.clientY, x0: e.clientX, y0: e.clientY, on: false, moved: false, drop: null, off: [] };
    const listen = (el, type, fn, opts) => { el.addEventListener(type, fn, opts); d.off.push(() => el.removeEventListener(type, fn, opts)); };

    listen(document, 'pointermove', (ev) => {
      if (ev.pointerId !== d.id) return;
      d.x = ev.clientX;
      d.y = ev.clientY;
      const far = Math.hypot(d.x - d.x0, d.y - d.y0) > (mouse ? 5 : 8);
      if (!d.on) {
        if (!far) return;
        if (!mouse || fixed) { _endCardDrag(); return; }   // the finger scrolls
        _pickUpCard();
      }
      if (far) d.moved = true;
      if (far && d.menu) _leaveHeldMenu();
      if (d.moved) _moveCardDrag();
    });
    listen(document, 'pointerup', (ev) => { if (ev.pointerId === d.id) _dropCard(); });
    listen(document, 'pointercancel', (ev) => { if (ev.pointerId === d.id) _cancelCardDrag(); });
    listen(document, 'keydown', (ev) => { if (ev.key === 'Escape' && d.on) { ev.preventDefault(); ev.stopImmediatePropagation(); _cancelCardDrag(); } }, true);
    // (On what was touched itself: its touch events go there even when the grid has been drawn again.)
    listen(e.target, 'touchmove', (ev) => { if (d.on && ev.cancelable) ev.preventDefault(); }, { passive: false });
    if (phone) {
      const timer = setTimeout(() => _openHeldMenu(fixed), _MENU_HOLD_MS);
      d.off.push(() => clearTimeout(timer));
      listen(window, 'contextmenu', (ev) => { if (d.menu) { ev.preventDefault(); ev.stopImmediatePropagation(); } }, true);   // (Android's, for the same hold)
    }
    if (!mouse && !fixed) {
      const timer = setTimeout(_pickUpCard, _DRAG_HOLD_MS);
      d.off.push(() => clearTimeout(timer));
    }
  });
}

function _pickUpCard() {
  const d = _drag;
  closeCardMenu();
  const r = d.card.getBoundingClientRect(), w = d.card.offsetWidth, h = d.card.offsetHeight;
  d.on = true;
  d.back = boardPlace();
  // Held where it was taken, or by its middle when it lies turned (the one in the hand is upright).
  const turned = Math.abs(r.width - w) > 1;
  d.dx = turned ? w / 2 : d.x0 - r.left;
  d.dy = turned ? h / 2 : d.y0 - r.top;
  d.w = w;
  d.h = h;
  const ghost = d.ghost = d.card.cloneNode(true);
  delete ghost.dataset.id;
  ghost.removeAttribute('onclick');
  ghost.classList.remove('bf-card-selected', 'bf-card-tapped', 'bf-card-stack-non-top');
  ghost.classList.add('bf-drag-ghost');
  ghost.style.width = w + 'px';
  ghost.style.height = h + 'px';
  d.label = document.createElement('div');
  d.label.className = 'bf-drag-label';
  document.body.append(ghost, d.label);
  document.body.classList.add('card-dragging');
  d.card.classList.add('bf-card-dragging');
  _placeGhost(d.x - d.dx, d.y - d.dy);
  const tick = () => { _scrollCardDrag(); d.frame = requestAnimationFrame(tick); };
  d.frame = requestAnimationFrame(tick);
  d.off.push(() => cancelAnimationFrame(d.frame));
}

/* Held still, on a phone: the card's menu comes up under the finger. */
function _openHeldMenu(fixed) {
  const d = _drag;
  if (!d || d.moved) return;
  if (fixed) { _endCardDrag(); _eatClick(700); }
  else {
    if (!d.on) _pickUpCard();
    d.menu = true;
    d.ghost.style.visibility = 'hidden';
    d.card.classList.remove('bf-card-dragging');
  }
  openCardMenu({ clientX: d.x, clientY: d.y }, d.key);
}

/* The finger goes on: it was a card to carry. */
function _leaveHeldMenu() {
  _drag.menu = false;
  closeCardMenu();
  _drag.ghost.style.visibility = '';
  document.querySelector(`#battlefield .bf-card[data-id="${CSS.escape(_drag.key)}"]`)?.classList.add('bf-card-dragging');
}

function _placeGhost(x, y, clip) {
  const g = _drag.ghost;
  g.style.transform = `translate(${x}px, ${y}px)`;
  g.style.clipPath = clip || '';
}

/* Near the top or bottom of the cards, they scroll along. */
function _scrollCardDrag() {
  const d = _drag;
  if (!d || !d.moved || d.tab || _zonePickerOpen) return;
  const el = boardScroller();
  const head = document.querySelector('.board-head').getBoundingClientRect().bottom;
  const foot = el.getBoundingClientRect().bottom;
  const edge = 56, by = d.y < head ? 0 : d.y < head + edge ? d.y - head - edge : d.y > foot - edge ? d.y - foot + edge : 0;
  if (!by) return;
  const was = el.scrollTop;
  el.scrollTop += by / 5;
  if (el.scrollTop !== was) _moveCardDrag();
}

function _moveCardDrag() {
  const d = _drag;
  const el = document.elementFromPoint(d.x, d.y);
  document.querySelectorAll('.bf-drop-before, .bf-drop-after, .bf-drop-on, .drop-on').forEach(x => x.classList.remove('bf-drop-before', 'bf-drop-after', 'bf-drop-on', 'drop-on'));
  d.ghost.classList.remove('bf-drag-snapped');
  d.drop = null;
  let text = '', at = null;

  const tab = el && el.closest('.zone-row, .zone-btn, .player-tab[data-player]');
  const zoneBtn = !!tab && tab.classList.contains('zone-btn');
  if (tab !== d.tab) {
    clearTimeout(d.tabTimer);
    d.tab = tab;
    if (zoneBtn) d.tabTimer = setTimeout(() => { if (_drag === d) toggleZonePicker(true); }, _DRAG_ZONES_MS);
    else if (tab) d.tabTimer = setTimeout(() => { if (_drag === d) (tab.dataset.zone ? showZone(tab.dataset.zone) : tab.classList.contains('active') || switchPlayer(tab.dataset.player)); }, _DRAG_TAB_MS);
  }
  if (!el || !el.closest('.board-bar')) toggleZonePicker(false);
  if (tab) {
    d.drop = zoneBtn ? null : tab.dataset.zone ? _dropInZone(d.key, tab.dataset.zone) : _dropOnList(d.key, tab.dataset.player);
    if (d.drop) tab.classList.add('drop-on');
    _placeGhost(d.x - d.dx, d.y - d.dy);
    // (The card in the hand covers the name of what it is over.)
    const player = !tab.dataset.zone && Battlefield.getPlayer(tab.dataset.player);
    d.label.textContent = !d.drop ? '' : player ? 'Target ' + player.name : _zoneName(tab.dataset.zone);
    d.label.style.transform = `translate(${d.x - d.dx + d.w / 2}px, ${d.y - d.dy + d.h / 2}px) translate(-50%, -50%)`;
    return;
  }

  let card = el && el.closest('#battlefield .bf-card[data-id]');
  if (!card && el) card = el.closest('#battlefield .bf-mutate-stack')?.querySelector('.bf-card[data-id]:not(.bf-card-stack-non-top)');
  if (card && card.dataset.id !== d.key) {
    const r = card.getBoundingClientRect(), across = (d.x - r.left) / r.width, low = d.y > r.top + r.height / 2;
    const cx = r.left + r.width / 2 - d.w / 2, top = r.top + r.height / 2 - card.offsetHeight / 2, h = card.offsetHeight;
    const middle = across > .18 && across < .82, on = middle ? _dropOnCard(d.key, card.dataset.id, low) : null;
    const why = middle && !on && !zoneRef(d.key) && !zoneRef(card.dataset.id) ? whyNotOnto(d.key, card.dataset.id) : null;
    if (on) {
      d.drop = on;
      text = on.label;
      at = r;
      card.classList.add('bf-drop-on');
      if (on.lies) {
        d.ghost.classList.add('bf-drag-snapped');
        // As it will lie: attached or mutated under, its foot shows below the card and what is there already (.bf-attached and
        // .bf-card-in-stack, styles.css, whose overlaps these are); mutated over, it covers the card.
        const pile = card.closest('.bf-attach-group, .bf-mutate-stack') || card;
        const over = d.w * (on.lies === 'behind' ? .84 : .55);
        if (on.lies === 'over') _placeGhost(cx, top - h * .06);
        else _placeGhost(cx, pile.getBoundingClientRect().bottom - over, `inset(${over}px 0 0 0)`);
      }
    } else if (why) d.drop = { run: () => _showSBAToast(why) };
    else if (!zoneRef(d.key) && !zoneRef(card.dataset.id) && _zoneView === 'battlefield') {
      const after = across > .5;
      card.classList.add(after ? 'bf-drop-after' : 'bf-drop-before');
      d.drop = { run: () => _reorderCard(d.key, card.dataset.id, after) };
    }
  }
  if (!d.ghost.classList.contains('bf-drag-snapped')) _placeGhost(d.x - d.dx, d.y - d.dy);
  d.label.textContent = text;
  if (at) d.label.style.transform = `translate(${at.left + at.width / 2}px, ${at.top + at.height / 2}px) translate(-50%, -50%)`;
}

/* The grid was drawn again, or another zone or player opened: a card held stays in the hand. */
function refreshCardDrag() {
  if (!cardDragOn()) return;
  const card = document.querySelector(`#battlefield .bf-card[data-id="${CSS.escape(_drag.key)}"]`);
  if (card) card.classList.add('bf-card-dragging');
  if (_drag.moved) _moveCardDrag();
}

function _endCardDrag() {
  const d = _drag;
  if (!d) return;
  _drag = null;
  clearTimeout(d.tabTimer);
  toggleZonePicker(false);
  d.off.forEach(fn => fn());
  if (!d.on) return;
  d.ghost.remove();
  d.label.remove();
  document.body.classList.remove('card-dragging');
  document.querySelectorAll('.bf-card-dragging, .bf-drop-before, .bf-drop-after, .bf-drop-on, .drop-on')
    .forEach(el => el.classList.remove('bf-card-dragging', 'bf-drop-before', 'bf-drop-after', 'bf-drop-on', 'drop-on'));
  // The click that letting go may send is no press on what is under it.
  _eatClick(60);
}

function _eatClick(ms) {
  const stop = (e) => { e.preventDefault(); e.stopPropagation(); };
  window.addEventListener('click', stop, { capture: true, once: true });
  setTimeout(() => window.removeEventListener('click', stop, true), ms);
}

function _cancelCardDrag() {
  const d = _drag;
  _endCardDrag();
  if (d.on && !d.menu) returnToPlace(d.back);
}

function _dropCard() {
  const d = _drag;
  _endCardDrag();
  if (!d.on) return;
  if (d.menu) return;
  if (!d.moved) { setTimeout(() => (isPhoneLayout() ? openCardMenu : pressCard)({ clientX: d.x, clientY: d.y }, d.key), 70); return; }   // held and let go
  if (d.drop) { _glideNot = d.key; d.drop.run(); }
  returnToPlace(d.back);
}

/* ─── What letting go does ─── */

/* Card `key` on permanent or zone card `targetKey`: { label, lies: 'behind' | 'over' | 'under' | none, run }, or null. */
function _dropOnCard(key, targetKey, low) {
  const p = Battlefield.getPermById(key);
  if (!p) return null;
  const has = (list) => list.some(c => c.id === targetKey);
  const copyCard = _isNonTokenCopyCard(p);

  const equip = getEquipCandidates(key, null);
  if (equip.ability && has(equip.candidates) && equip.currentTarget !== targetKey) {
    return { label: equip.isFortify ? 'Fortify' : 'Attach', lies: 'behind', run: () => { Battlefield.applyEquipAttachment(key, equip.ability.index, targetKey); _evaluateAndRender(); } };
  }
  if (p.hasBestow && !copyCard && Battlefield.getBestowTarget(key) !== targetKey && has(getBestowCandidates(key))) {
    return { label: 'Bestow', lies: 'behind', run: () => { Battlefield.applyBestow(key, targetKey); _evaluateAndRender(); } };
  }
  if (p.hasMutate && !copyCard && has(getMutateCandidates(key))) {
    return { label: low ? 'Mutate under' : 'Mutate over', lies: low ? 'under' : 'over',
      run: () => { Battlefield.applyMutate(key, targetKey, low ? 'under' : 'top'); _evaluateAndRender(); } };
  }
  const text = _textChangeEffect(key), kind = text && (text.params.changeType || 'color_or_land');
  if (text && !['color_global', 'exchange_text', 'volrath_text'].includes(kind) && has(getTextChangeCandidates(key).candidates)) {
    return { label: 'Change the text', run: () => {
      openTextChangeModal(key);
      const list = document.getElementById('text-target-select');
      list.value = targetKey;
      list.dispatchEvent(new Event('change', { bubbles: true }));
    } };
  }
  return _dropOnList(key, targetKey);
}

/* The lists on the card's row in the timestamp list that offer `value` (a card or a player): the first still open. */
function _dropOnList(key, value) {
  const row = document.querySelector(`.ts-item[data-id="${CSS.escape(key)}"]`);
  const lists = !row ? [] : [...row.querySelectorAll('select.ts-target-select')].filter(s => _pickKeyOf(s.value) !== value && [...s.options].some(o => !o.disabled && _pickKeyOf(o.value) === value));
  const list = lists.find(s => !s.value) || lists[0];
  if (!list) return null;
  const fs = Battlefield.getAllFinalStates().get(key);
  const copies = /^setCopyTarget/.test(list.getAttribute('onchange'));
  const attaches = !copies && !!fs && (fs.subtypes || []).includes('Aura') && !zoneRef(value) && !!Battlefield.getPermById(value);
  return { label: copies ? 'Copy' : attaches ? 'Attach' : 'Target', lies: attaches ? 'behind' : '', run: () => {
    list.value = [...list.options].find(o => _pickKeyOf(o.value) === value).value;
    list.dispatchEvent(new Event('change', { bubbles: true }));
  } };
}

function _dropInZone(key, zone) {
  const ref = zoneRef(key);
  if (!ref) return zonesForPerm(Battlefield.getPermById(key)).includes(zone) ? { run: () => movePermToZone(key, zone) } : null;
  if (zone === ref.zone || zone === 'command' || (ref.commander && (zone !== 'battlefield' || Battlefield.commanderOnBattlefield(ref.commander)))) return null;
  return { run: () => moveZoneCard(key, zone) };
}

/* The timestamp just before or after another card's (over every permanent, so other players' cards keep their places). */
function _reorderCard(key, targetId, after) {
  const order = Battlefield.permanents.slice().sort((a, b) => a.timestamp - b.timestamp).map(p => p.id);
  const from = order.indexOf(key);
  if (from < 0 || !order.includes(targetId)) return;
  order.splice(from, 1);
  order.splice(order.indexOf(targetId) + (after ? 1 : 0), 0, key);
  Battlefield.reorderTimestamps(order);
  _evaluateAndRender();
}
/* [END: CARD-DRAG] */
