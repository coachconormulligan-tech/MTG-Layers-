/* ui-phone.js — the phone layout.

   The board is the one place on a phone, and what else there is comes over it (Conor, 2026-12-27, after a weather app he likes):
   - the chosen card in short is a strip at the top of the board (renderLayerStrip). Pulled down, or pressed, it brings the
     Layer Inspector down with it and comes to rest at the foot; pulled up it goes back: "layers";
   - "Timestamps" is a handle at the foot; pulled up, the cards in timestamp order come with it (ui-timestamp-cards.js): "timestamps";
   - the card search opens from "Add a card" and is gone once a card is chosen: "search".
   The page itself never scrolls here, only the board and the two sheets do, each by itself: so Safari's bars stay as they are and
   nothing moves behind a menu. Never scroll the window for the board: use boardScroller() and bringToCard().
   Styles are in the PHONE block at the end of styles.css, under the same query.
   A press on a card opens its menu (pressCard, ui-battlefield.js); a card held is picked up (ui-card-drag.js).
   No game logic: every button calls a handler that exists elsewhere. */

/* [KEY: PHONE] */
const PHONE_QUERY = '(max-width: 900px), (max-height: 500px) and (pointer: coarse)';   // keep in step with styles.css
const _phoneMq = window.matchMedia(PHONE_QUERY);
let _phoneView = 'board';

function isPhoneLayout() { return _phoneMq.matches; }

/* Show the board, or one of what opens over it: 'layers', 'timestamps', 'search'. (On a wide screen only the attribute changes.) */
function showPhoneView(view) {
  const was = _phoneView;
  _phoneView = view;
  document.body.dataset.phoneView = view;
  _syncSheets();
  if (was === 'search' && view !== 'search') {
    document.getElementById('card-search-input').blur();
    if (isPhoneLayout()) closeSearch();
  }
  if (view === 'board' && was !== 'board' && _newCardKey) { centerNewCard(); if (_newCardKey) afterRender(centerNewCard); }   // (a card just added is not drawn yet)
  notePlace();
}

/* What is not open is not reached by a key or a screen reader either. */
function _syncSheets() {
  const phone = isPhoneLayout(), shut = (id, view) => { document.getElementById(id).inert = phone && _phoneView !== view; };
  shut('inspector', 'layers');
  shut('timestamp-cards', 'timestamps');
  shut('timestamp-list', 'timestamps');
  document.getElementById('layer-strip').setAttribute('aria-expanded', _phoneView === 'layers');
  document.getElementById('timestamp-pull').setAttribute('aria-expanded', _phoneView === 'timestamps');
}

/* The search and the legal notice are on the page once: on a phone the first is in its own sheet and the second under the cards. */
function _placePhoneParts() {
  const phone = isPhoneLayout(), search = document.querySelector('.search-section'), notice = document.querySelector('.site-legal-notice');
  if (phone) document.getElementById('phone-search').append(search);
  else document.querySelector('.left-panel').prepend(search);
  if (phone) document.querySelector('.board-scroll').append(notice);
  else document.getElementById('phone-search').after(notice);
  _syncSheets();
}

/* What scrolls the cards. */
function boardScroller() { return document.querySelector(isPhoneLayout() ? '.board-scroll' : '.battlefield-section'); }

/* An element brought into sight inside its own scroller, which scrollIntoView does not do: it also moves what is around it. */
function scrollInside(box, el, block) {
  const r = el.getBoundingClientRect(), b = box.getBoundingClientRect();
  box.scrollTop += block === 'center' ? r.top + r.height / 2 - b.top - b.height / 2 : r.top - b.top;
}

/* A card of the board brought into sight. It stays where it is when all of it is there already. */
function bringToCard(card) {
  if (!card) return;
  if (!isPhoneLayout()) { card.scrollIntoView({ block: 'nearest' }); return; }
  const box = boardScroller(), r = card.getBoundingClientRect(), b = box.getBoundingClientRect();
  const whole = r.top >= b.top && r.bottom <= b.bottom;
  if (!whole || document.documentElement.classList.contains('cards-one-up')) scrollInside(box, card, 'center');
}

/* A card added since the board was last seen is in sight when it is shown. */
let _newCardKey = null;
function noteNewCard(id) { _newCardKey = id; if (_phoneView === 'board') afterRender(centerNewCard); }
function centerNewCard() {
  const card = _newCardKey && document.querySelector(`#battlefield .bf-card[data-id="${CSS.escape(_newCardKey)}"]`);
  if (!card || !isPhoneLayout() || _phoneView !== 'board' || document.body.classList.contains('landing-active')) return;
  _newCardKey = null;
  bringToCard(card);
}

/* Another zone or player is opened: from its first card. */
function boardTurned() { boardScroller().scrollTop = 0; }

/* [KEY: LAYER-STRIP]
   The chosen card in short: its name and type line now, its power and toughness, and the number of each layer that changed it. */
function renderLayerStrip() {
  if (!isPhoneLayout()) return;
  drawInto(document.getElementById('layer-strip'), _layerStripHtml());
}

function _layerStripHtml() {
  const zone = zoneSelection(), perm = zone ? null : Battlefield.getPermById(Battlefield.inspectedId);
  const pull = '<span class="strip-pull"></span>';
  if (!zone && !perm) return `<span class="strip-none">${Battlefield.permanents.some(p => !p.isEmblem) ? 'Choose a card to see its layers' : 'No card on the board'}</span>${pull}`;
  const pseudo = perm && (perm.isEmblem || (perm.isManualEffect && !perm.isSpell));
  const result = pseudo ? null : zone ? zoneCardState(zone) : Battlefield.evaluate();
  const label = perm && perm.label ? ' ' + perm.label : '';
  if (!result || !result.final) {
    const what = !perm ? '' : perm.isEmblem ? 'Emblem' : perm.isTriggeredAbility ? 'Triggered ability' : perm.isActivatedAbility ? 'Activated ability' : '';
    return `<span class="strip-name">${escapeHtml((perm || zone.card || {}).name || '')}${label}</span><span class="strip-type">${what}</span>${pull}`;
  }
  const { final, base } = result;
  const name = (perm ? _stateName(final, perm) : final.name) || 'No name';
  const reached = [...new Set(result.layers.filter(_effectCount).map(l => String(l.id)[0]))].map(id => `<span class="layer-badge">${id}</span>`).join('');   // (7a to 7e are one)
  return `<span class="strip-name">${final.name !== base.name ? `<span class="state-new">${escapeHtml(name)}</span>` : escapeHtml(name)}${label}</span>
    ${final.types.includes('Creature') ? `<strong class="strip-pt">${_finalPtHtml(final, base)}</strong>` : ''}
    <span class="strip-type">${_buildTypeLineHtml(final, base, true)}</span>
    ${reached ? `<span class="strip-layers" aria-label="Layers that changed it">${reached}</span>` : ''}${pull}`;
}
/* [END: LAYER-STRIP] */

/* [KEY: PULL]
   A sheet drawn out by its handle: it follows the finger, and let go it goes on the way it was going. `way`: 1 = down to open, -1 = up.
   A press on the handle opens or closes it. Only the sheet moves (one transform), nothing is laid out meanwhile. */
function _bindPull(handle, sheet, view, way) {
  const scrim = document.getElementById('phone-scrim');
  let d = null, dragged = false;
  const place = (p) => {
    sheet.style.transform = `translateY(${-way * (1 - p) * d.room}px)`;
    scrim.style.opacity = p * .6;
  };
  handle.addEventListener('pointerdown', (e) => {
    dragged = false;
    if (!isPhoneLayout() || !e.isPrimary || e.button !== 0 || d || e.target.closest('.seg')) return;
    const own = parseFloat(getComputedStyle(handle).height);
    d = { id: e.pointerId, y: e.clientY, from: _phoneView === view ? 1 : 0, p: 0, room: sheet.offsetHeight - own, on: false, last: [[e.timeStamp, e.clientY]] };
  });
  // (On the document: a quick mouse is off the handle before it has moved.)
  document.addEventListener('pointermove', (e) => {
    if (!d || e.pointerId !== d.id) return;
    const by = e.clientY - d.y;
    if (!d.on) {
      if (Math.abs(by) < 6) return;
      d.on = dragged = true;
      d.y += Math.sign(by) * 6;             // (from where it was taken up, so that it does not jump)
      document.body.classList.add('sheet-moving');
      sheet.classList.add('sheet-held');
    }
    d.last = [...d.last.filter(([at]) => e.timeStamp - at < 90), [e.timeStamp, e.clientY]];
    d.p = Math.max(0, Math.min(1, d.from + way * (e.clientY - d.y) / d.room));
    place(d.p);
  });
  const end = (e) => {
    if (!d || e.pointerId !== d.id) return;
    const { on, from, p, last } = d;
    d = null;
    if (!on) return;
    const [at, y] = last[0], speed = way * (e.clientY - y) / Math.max(1, e.timeStamp - at);   // px a ms, towards open
    const open = e.type === 'pointercancel' ? from : speed > .3 ? 1 : speed < -.3 ? 0 : p > (from ? .7 : .3) ? 1 : 0;
    sheet.classList.remove('sheet-held');
    sheet.getBoundingClientRect();          // (where it is now is where the rest of the way starts)
    sheet.style.transform = scrim.style.opacity = '';
    document.body.classList.remove('sheet-moving');
    showPhoneView(open ? view : 'board');
  };
  document.addEventListener('pointerup', end);
  document.addEventListener('pointercancel', end);
  const press = (e) => {
    if (!isPhoneLayout() || dragged || e.target.closest('.seg, .bf-card-alltypes-chip')) { dragged = false; return; }
    showPhoneView(_phoneView === view ? 'board' : view);
  };
  handle.addEventListener('click', press);
  if (handle.getAttribute('role') === 'button') handle.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); press(e); }
  });
}
/* [END: PULL] */

/* [KEY: CARD-ANSWER]
   The top of a card's menu on a phone, where the menu covers the board: what the card is now,
   then the layers that made it so, each with how many effects did it; one press opens that layer. */
function _cardAnswer(key) {
  if (!isPhoneLayout()) return null;
  const ref = zoneRef(key), perm = ref ? null : Battlefield.getPermById(key);
  if (ref ? ref.entry && ref.entry.isFaceDown : !perm || perm.isEmblem || (perm.isManualEffect && !perm.isSpell)) return null;
  const result = ref ? zoneCardState(ref) : Battlefield.evaluate();
  return result && result.final ? result : null;
}

function _cardAnswerHead(result) {
  const { final, base } = result;
  return `<div class="card-menu-state"><span>${_buildTypeLineHtml(final, base, true)}</span>${final.types.includes('Creature') ? `<strong>${_finalPtHtml(final, base)}</strong>` : ''}</div>`;
}

function _phoneLayersItem(key) {
  if (!isPhoneLayout()) return [];
  const open = (id) => { showPhoneView('layers'); document.getElementById('inspector').scrollTop = 0; if (id) openInspLayer(id); };
  const result = _cardAnswer(key);
  const reached = result ? [...result.layers].reverse().filter(_effectCount) : [];
  return [...reached.map(l => ({ label: l.name, badge: String(l.id), hint: _effectCount(l), run: () => open(l.id) })),
    { label: reached.length ? 'All layers' : 'Layers', run: () => open() }, { sep: true }];
}
/* [END: CARD-ANSWER] */

/* The name at the top of the layers opens a list of the cards, so that going through them needs no trip to the board. */
function addCardPicker(panel) {
  const title = isPhoneLayout() && panel.querySelector('.insp-title');
  if (!title) return;
  title.insertAdjacentHTML('beforeend', uiIcon('chevron'));
  title.setAttribute('role', 'button');
  title.tabIndex = 0;
  title.setAttribute('onclick', "if (event.target.closest('button, [onclick]') === this) openCardPicker()");
  title.setAttribute('onkeydown', "if (event.key === 'Enter') openCardPicker()");
}

function openCardPicker() {
  const players = Battlefield.players.length > 1;
  _openMenu({ title: 'Cards', x: 0, y: 0, build: () => Battlefield.permanents.filter(p => !p.isEmblem).sort((a, b) => a.timestamp - b.timestamp).map(p => ({
    label: p.name + (p.label ? ' ' + p.label : ''), hint: players ? Battlefield.getPlayerName(p.controller || p.owner || 'player_0') : '',
    on: p.id === Battlefield.inspectedId, run: () => selectInspected(p.id),
  })) });
}

/* [KEY: TOUCH-REORDER]
   Drag a row by its handle with a finger. HTML5 drag and drop (initDragDrop, the landing list) is for the
   mouse: on a phone it needs a long press and fights with scrolling. The rows move as the finger does, as
   they do with the mouse; `done` reads the new order off the page. */
function bindTouchReorder(container, rowSelector, handleSelector, done) {
  container.querySelectorAll(handleSelector).forEach(handle => {
    if (handle._reorderBound) return;   // (a row outlives a drawing: drawInto)
    handle._reorderBound = true;
    handle.addEventListener('pointerdown', (e) => {
      if (e.pointerType === 'mouse') return;
      const row = handle.closest(rowSelector);
      if (!row) return;
      e.preventDefault();
      row.draggable = false;                 // no native drag from a long press meanwhile
      row.classList.add('ts-dragging');
      let y = e.clientY, moved = false, frame = 0;

      const place = () => {
        const rows = [...container.querySelectorAll(rowSelector)];
        const next = rows.find(r => r !== row && y < r.getBoundingClientRect().top + r.offsetHeight / 2);
        if (next ? row.nextElementSibling === next : rows[rows.length - 1] === row) return;
        container.insertBefore(row, next || null);
        moved = true;
      };
      // Near the top or bottom of what scrolls (the list itself, or the page), it scrolls along
      const inside = getComputedStyle(container).overflowY === 'auto', box = inside ? container : document.scrollingElement;
      const from = inside ? container.getBoundingClientRect().top : 0, to = inside ? container.getBoundingClientRect().bottom : window.innerHeight;
      const tick = () => {
        const edge = 60;
        const by = y < from + edge ? y - from - edge : y > to - edge ? y - to + edge : 0;
        if (by) { box.scrollTop += by / 6; place(); }
        frame = requestAnimationFrame(tick);
      };
      const move = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        y = ev.clientY;
        place();
      };
      const end = (ev) => {
        if (ev.pointerId !== e.pointerId) return;
        cancelAnimationFrame(frame);
        document.removeEventListener('pointermove', move);
        document.removeEventListener('pointerup', end);
        document.removeEventListener('pointercancel', end);
        row.draggable = true;
        row.classList.remove('ts-dragging');
        if (moved) done();
      };
      // (On the document: the row is moved in the page while it is dragged, which would end a pointer capture.)
      document.addEventListener('pointermove', move);
      document.addEventListener('pointerup', end);
      document.addEventListener('pointercancel', end);
      frame = requestAnimationFrame(tick);
    });
  });
}
/* [END: TOUCH-REORDER] */

/* [KEY: SHEET]
   A menu or pop-up that came up from the foot of the screen goes when it is pulled down: from its top, or from anywhere in it that is
   not scrolled. (Safari only lets a touch be kept from scrolling where a touchmove listener was when it began, so each gets its own
   as it is put on the page.) */
function _bindSheet(el) {
  if (el._sheetBound) return;
  el._sheetBound = true;
  let d = null;
  const sheetOf = (t) => el.id === 'card-menu' ? el : t.closest('.modal-overlay > *');
  el.addEventListener('touchstart', (e) => {
    d = null;
    const sheet = isPhoneLayout() && e.touches.length === 1 && sheetOf(e.target);
    if (!sheet || e.target.closest('input, select, textarea, [draggable="true"], .ts-handle')) return;
    for (let n = e.target; n && n !== sheet.parentElement; n = n.parentElement) if (n.scrollTop > 0) return;
    d = { sheet, x: e.touches[0].clientX, y: e.touches[0].clientY, by: 0, at: e.timeStamp, on: false };
  }, { passive: true });
  el.addEventListener('touchmove', (e) => {
    if (!d) return;
    const dx = e.touches[0].clientX - d.x, dy = e.touches[0].clientY - d.y;
    if (!d.on) {
      if (Math.abs(dx) < 6 && Math.abs(dy) < 6) return;
      if (dy < 0 || Math.abs(dx) > dy) { d = null; return; }     // (scrolling down the list, or sideways)
      d.on = true;
      d.sheet.style.transition = d.sheet.style.animation = 'none';
    }
    if (e.cancelable) e.preventDefault();
    d.by = Math.max(0, dy);
    d.sheet.style.transform = `translateY(${d.by}px)`;
  }, { passive: false });
  const end = (e) => {
    if (!d || !d.on) { d = null; return; }
    const { sheet, by, at } = d;
    d = null;
    const quick = by > 40 && by / Math.max(1, e.timeStamp - at) > .5;
    const goes = e.type === 'touchend' && (quick || by > Math.min(140, sheet.offsetHeight * .4));
    sheet.style.transition = 'transform .18s ease-out';
    sheet.style.transform = goes ? 'translateY(100%)' : '';
    setTimeout(() => {
      if (goes) { if (el.id === 'card-menu') { if (el.isConnected) closeCardMenu(); } else el.click(); }
      sheet.style.transition = sheet.style.transform = sheet.style.animation = '';
    }, goes ? 170 : 180);
  };
  el.addEventListener('touchend', end);
  el.addEventListener('touchcancel', end);
}

function _watchSheets() {
  new MutationObserver((changes) => changes.forEach(c => c.addedNodes.forEach(n => {
    if (n.nodeType === 1 && (n.id === 'card-menu' || n.classList.contains('modal-overlay'))) _bindSheet(n);
  }))).observe(document.body, { childList: true });
}
/* [END: SHEET] */

document.addEventListener('DOMContentLoaded', () => {
  _placePhoneParts();
  showPhoneView(_phoneView);
  _watchSheets();
  _bindPull(document.getElementById('layer-strip'), document.querySelector('.right-panel'), 'layers', 1);
  _bindPull(document.getElementById('timestamp-head'), document.querySelector('.left-panel'), 'timestamps', -1);
  // Another zone or player is chosen on the board.
  document.querySelector('.board-head').addEventListener('click', (e) => {
    if (isPhoneLayout() && _phoneView !== 'board' && e.target.closest('.zone-picker, .player-tab')) showPhoneView('board');
  }, true);
  document.getElementById('inspector').addEventListener('scroll', () => document.getElementById('dep-reason-popup')?.remove(), { passive: true });
  // A phone turned on its side, or a window made wider: cards are drawn for the new width.
  _phoneMq.addEventListener('change', () => {
    _placePhoneParts();
    applyBfCardSize();
    if (!document.body.classList.contains('landing-active')) renderAll();
  });
  window.addEventListener('resize', () => { if (isPhoneLayout()) applyBfCardSize(); });
});
/* [END: PHONE] */
