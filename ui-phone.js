/* ui-phone.js — the phone layout.

   On a phone the three columns do not fit side by side, so each is a view of its own behind the tab bar
   at the foot of the screen: "cards" (search, timestamps), "board" (the battlefield and the other zones) and
   "layers" (the Layer Inspector). Styles are in the PHONE block at the end of styles.css, under the same query.
   A press on a card opens its menu (pressCard, ui-battlefield.js); a card held is picked up (ui-card-drag.js).
   No game logic: every button calls a handler that exists elsewhere. */

/* [KEY: PHONE] */
const PHONE_QUERY = '(max-width: 900px), (max-height: 500px) and (pointer: coarse)';   // keep in step with styles.css
const _phoneMq = window.matchMedia(PHONE_QUERY);
let _phoneView = 'board';
const _phoneScroll = {};

function isPhoneLayout() { return _phoneMq.matches; }

/* Show one of the three views, where it was last scrolled to. (On a wide screen only the attribute changes.) */
function showPhoneView(view) {
  if (view !== _phoneView && isPhoneLayout()) _phoneScroll[_phoneView] = window.scrollY;
  const moved = view !== _phoneView;
  _phoneView = view;
  document.body.dataset.phoneView = view;
  document.querySelectorAll('.phone-tab').forEach(tab => {
    if (tab.dataset.view === view) tab.setAttribute('aria-current', 'page');
    else tab.removeAttribute('aria-current');
  });
  if (moved && isPhoneLayout()) {
    window.scrollTo(0, _phoneScroll[view] || 0);
    if (view === 'board' && _newCardKey) { centerNewCard(); if (_newCardKey) afterRender(centerNewCard); }   // (a card just added is not drawn yet)
  }
  notePlace();
}

/* A card added since the board was last seen is the one in the middle of the screen when it is shown. */
let _newCardKey = null;
function noteNewCard(id) { _newCardKey = id; if (_phoneView === 'board') afterRender(centerNewCard); }
function centerNewCard() {
  const card = _newCardKey && document.querySelector(`#battlefield .bf-card[data-id="${CSS.escape(_newCardKey)}"]`);
  if (!card || !isPhoneLayout() || _phoneView !== 'board' || document.body.classList.contains('landing-active')) return;
  _newCardKey = null;
  card.scrollIntoView({ block: 'center' });
}

/* Another zone or player is opened: from its first card. */
function boardTurned() {
  document.querySelector('.battlefield-section').scrollTop = 0;
  if (!isPhoneLayout()) return;
  if (_phoneView === 'board') window.scrollTo(0, 0); else _phoneScroll.board = 0;
}

/* [KEY: CARD-ANSWER]
   The top of a card's menu on a phone, where the menu covers the board and the Layer Inspector is another view: what the card is now,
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
  const open = (id) => { _phoneScroll.layers = 0; showPhoneView('layers'); if (id) openInspLayer(id); };
  const result = _cardAnswer(key);
  const reached = result ? [...result.layers].reverse().filter(_effectCount) : [];
  return [...reached.map(l => ({ label: l.name, badge: String(l.id), hint: _effectCount(l), run: () => open(l.id) })),
    { label: reached.length ? 'All layers' : 'Layers', run: () => open() }, { sep: true }];
}
/* [END: CARD-ANSWER] */

/* The name at the top of the Layers view opens a list of the cards, so that going through them needs no trip to the board. */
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
    on: p.id === Battlefield.inspectedId, run: () => { selectInspected(p.id); window.scrollTo(0, 0); },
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
      // Near the top or bottom of the screen the page scrolls along
      const tick = () => {
        const edge = 90;
        const by = y < edge ? y - edge : y > window.innerHeight - edge ? y - (window.innerHeight - edge) : 0;
        if (by) { window.scrollBy(0, by / 6); place(); }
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
  showPhoneView(_phoneView);
  _watchSheets();
  // A phone turned on its side, or a window made wider: cards are drawn for the new width.
  _phoneMq.addEventListener('change', () => {
    applyBfCardSize();
    if (!document.body.classList.contains('landing-active')) renderAll();
  });
  window.addEventListener('resize', () => { if (isPhoneLayout()) applyBfCardSize(); });
});
/* [END: PHONE] */
