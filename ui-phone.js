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
  if (moved && isPhoneLayout()) window.scrollTo(0, _phoneScroll[view] || 0);
}

/* The first items of a card's menu on a phone, where the Layer Inspector and the card's lists are in the other views. */
function _phoneLayersItem() {
  return isPhoneLayout() ? [{ label: 'Layers', run: () => { _phoneScroll.layers = 0; showPhoneView('layers'); } }] : [];
}

function _phoneChoicesItem(permId) {
  const row = isPhoneLayout() && document.querySelector(`.ts-item[data-id="${CSS.escape(permId)}"]`);
  if (!row || !row.querySelector('select, input, .ts-actions button, .cda-counter-row button, .modal-mode-btn')) return [];
  return [{ label: 'Targets and choices', run: () => {
    showPhoneView('cards');
    const now = document.querySelector(`.ts-item[data-id="${CSS.escape(permId)}"]`);
    if (now) now.scrollIntoView({ block: 'center' });
  } }];
}

/* [KEY: TOUCH-REORDER]
   Drag a row by its handle with a finger. HTML5 drag and drop (initDragDrop, the landing list) is for the
   mouse: on a phone it needs a long press and fights with scrolling. The rows move as the finger does, as
   they do with the mouse; `done` reads the new order off the page. */
function bindTouchReorder(container, rowSelector, handleSelector, done) {
  container.querySelectorAll(handleSelector).forEach(handle => {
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

document.addEventListener('DOMContentLoaded', () => {
  showPhoneView(_phoneView);
  // A phone turned on its side, or a window made wider: cards are drawn for the new width.
  _phoneMq.addEventListener('change', () => {
    applyBfCardSize();
    if (!document.body.classList.contains('landing-active')) renderAll();
  });
});
/* [END: PHONE] */
