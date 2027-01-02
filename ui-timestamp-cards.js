/* ui-timestamp-cards.js — the timestamps as the cards themselves (phones: the "timestamps" sheet of ui-phone.js).

   Small pictures of everything that has a timestamp, the earliest first. One is held and moved between the others, which make
   room for it as on a phone's home screen, and letting go gives it the timestamp of that place. A press does what a press on the
   card does. The same order as the list (ui-timestamp.js), which is there for what a row asks: "Cards" and "List" choose between them. */

/* [KEY: TIMESTAMP-CARDS] */
const _TS_MODE_KEY = 'layer-inspector-timestamp-view', _TS_HOLD_MS = 200;
let _tsHeld = null;   // the card in the hand

/* `quiet`: for this once, as the list is needed; what was chosen is not forgotten. */
function setTimestampMode(mode, quiet) {
  if (!quiet) { try { localStorage.setItem(_TS_MODE_KEY, mode); } catch (e) { /* ignore */ } }
  document.getElementById('timestamp-section').dataset.mode = mode;
  document.querySelectorAll('#timestamp-mode button').forEach(b => b.setAttribute('aria-pressed', b.dataset.mode === mode));
}

function renderTimestampCards() {
  if (!isPhoneLayout() || _tsHeld) return;
  const items = Battlefield.permanents.filter(p => !p.isDungeon).sort((a, b) => a.timestamp - b.timestamp), players = Battlefield.players.length > 1;
  drawInto(document.getElementById('timestamp-cards'), items.length ? items.map((p, i) => {
    const source = p.imageUri ? p : Battlefield.getPermById(p.abilitySourceId) || p, picture = pictureOf(source);
    const what = p.isEmblem ? _emblemWord(p) : p._isCrewEffect ? 'Crewed' : p._isSaddleEffect ? 'Saddled' : p.isTriggeredAbility || p.isActivatedAbility ? 'Ability' : p.isSpell ? 'Spell' : '';
    const whose = players ? Battlefield.getPlayerName(p.controller || p.owner || 'player_0') : '';
    const name = p.name + (p.label ? ' ' + p.label : '');
    return `<div class="ts-card${p.id === Battlefield.inspectedId ? ' ts-card-on' : ''}" data-id="${escapeAttr(p.id)}" role="button" tabindex="0" aria-label="${escapeAttr(`${i + 1}. ${name}`)}">
      <span class="ts-card-pic">${picture ? `<img src="${escapeAttr(picture)}" alt="" draggable="false" decoding="async">` : `<span class="ts-card-words">${escapeHtml(name)}</span>`}${what ? `<span class="ts-card-what">${what}</span>` : ''}</span>
      <span class="ts-card-foot"><b>${i + 1}</b>${p.label ? ` ${escapeHtml(p.label)}` : ''}${whose ? ` <span>${escapeHtml(whose)}</span>` : ''}</span>
    </div>`;
  }).join('') : '<div class="ts-empty">No cards added yet</div>');
}

/* Nothing moves by itself for someone who asked for less motion. */
const _tsStill = () => matchMedia('(prefers-reduced-motion: reduce)').matches;

/* The others glide to their new places when `change` has moved one of them. */
function _tsGlide(box, but, change) {
  const cards = [...box.querySelectorAll('.ts-card')].filter(c => c !== but);
  const from = cards.map(c => { const r = c.getBoundingClientRect(); return [r.left, r.top]; });
  cards.forEach(c => c._tsGlide?.cancel());
  change();
  cards.forEach((c, i) => {
    const r = c.getBoundingClientRect(), dx = from[i][0] - r.left, dy = from[i][1] - r.top;
    if ((dx || dy) && !_tsStill()) c._tsGlide = c.animate([{ transform: `translate(${dx}px, ${dy}px)` }, { transform: 'none' }], { duration: 200, easing: 'cubic-bezier(.2, .8, .2, 1)' });
  });
}

function _bindTimestampCards(box) {
  // (Always there: Safari only lets a touch be kept from scrolling where such a listener was when it began.)
  box.addEventListener('touchmove', (e) => { if (_tsHeld && e.cancelable) e.preventDefault(); }, { passive: false });
  box.addEventListener('contextmenu', (e) => e.preventDefault());
  let pressed = false;
  box.addEventListener('click', (e) => {
    const card = e.target.closest('.ts-card');
    if (card && pressed) pressTimestampName(e, card.dataset.id);
  });
  box.addEventListener('keydown', (e) => {
    const card = (e.key === 'Enter' || e.key === ' ') && e.target.closest('.ts-card');
    if (card) { e.preventDefault(); const r = card.getBoundingClientRect(); pressTimestampName({ clientX: r.left, clientY: r.top }, card.dataset.id); }
  });
  box.addEventListener('pointerdown', (e) => {
    const card = e.target.closest('.ts-card');
    pressed = true;
    if (!card || _tsHeld || !e.isPrimary || e.button !== 0) return;
    const id = e.pointerId, x0 = e.clientX, y0 = e.clientY, order = () => [...box.querySelectorAll('.ts-card')], was = order().map(c => c.dataset.id).join();
    let x = x0, y = y0, frame = 0, sx = 0, sy = 0;
    // Where the card lies when nothing holds it, on the screen.
    const home = () => { const b = box.getBoundingClientRect(); return [b.left + card.offsetLeft - box.scrollLeft, b.top + card.offsetTop - box.scrollTop]; };
    const follow = () => { const [hx, hy] = home(); card.style.transform = `translate(${x - sx - hx}px, ${y - sy - hy}px) scale(1.08)`; };
    const take = () => {
      if (_tsHeld) return;
      _tsHeld = card;
      pressed = false;
      const [hx, hy] = home();
      sx = x0 - hx; sy = y0 - hy;
      card.classList.add('ts-card-held');
      follow();
      frame = requestAnimationFrame(tick);
    };
    const settle = () => {
      const b = box.getBoundingClientRect(), px = x - b.left + box.scrollLeft, py = y - b.top + box.scrollTop, cards = order();
      const over = cards.find(c => c !== card && px >= c.offsetLeft && px <= c.offsetLeft + c.offsetWidth && py >= c.offsetTop && py <= c.offsetTop + c.offsetHeight);
      const last = cards[cards.length - 1], past = !over && last !== card && (py > last.offsetTop + last.offsetHeight || (py > last.offsetTop && px > last.offsetLeft + last.offsetWidth));
      const to = over || (past ? last : null);
      if (!to) return;
      _tsGlide(box, card, () => to[cards.indexOf(to) > cards.indexOf(card) ? 'after' : 'before'](card));
      order().forEach((c, i) => { c.querySelector('.ts-card-foot b').textContent = i + 1; });
    };
    const tick = () => {
      const b = box.getBoundingClientRect(), edge = 50, by = y < b.top + edge ? y - b.top - edge : y > b.bottom - edge ? y - b.bottom + edge : 0;
      if (by) { const at = box.scrollTop; box.scrollTop += by / 6; if (box.scrollTop !== at) { settle(); follow(); } }
      frame = requestAnimationFrame(tick);
    };
    const move = (ev) => {
      if (ev.pointerId !== id) return;
      x = ev.clientX; y = ev.clientY;
      if (!_tsHeld) {
        if (Math.hypot(x - x0, y - y0) < 7) return;
        pressed = false;
        // A finger moved at once scrolls, where there is anything to scroll.
        if (ev.pointerType !== 'mouse' && box.scrollHeight > box.clientHeight + 1) { end(ev); return; }
        take();
      }
      settle();
      follow();
    };
    const end = (ev) => {
      if (ev.pointerId !== id) return;
      clearTimeout(timer);
      cancelAnimationFrame(frame);
      ['pointermove', 'pointerup', 'pointercancel'].forEach(t => document.removeEventListener(t, t === 'pointermove' ? move : end));
      if (_tsHeld !== card) return;
      _tsHeld = null;
      const at = getComputedStyle(card).transform;
      card.style.transform = '';
      card.classList.remove('ts-card-held');
      if (!_tsStill()) card.animate([{ transform: at, zIndex: 5 }, { transform: 'none', zIndex: 5 }], { duration: 180, easing: 'cubic-bezier(.2, .8, .2, 1)' });
      const now = order().map(c => c.dataset.id);
      if (now.join() === was) return;
      // (What is not shown here, a dungeon, keeps its place among all.)
      const all = Battlefield.permanents.slice().sort((a, b) => a.timestamp - b.timestamp).map(p => p.id);
      let next = 0;
      Battlefield.reorderTimestamps(all.map(one => now.includes(one) ? now[next++] : one));
      _evaluateAndRender();
    };
    const timer = e.pointerType === 'mouse' ? 0 : setTimeout(take, _TS_HOLD_MS);
    // (On the document: the card is moved in the page while it is held, which would end a pointer capture.)
    document.addEventListener('pointermove', move);
    document.addEventListener('pointerup', end);
    document.addEventListener('pointercancel', end);
  });
}

document.addEventListener('DOMContentLoaded', () => {
  let mode = 'cards';
  try { mode = localStorage.getItem(_TS_MODE_KEY) || mode; } catch (e) { /* ignore */ }
  setTimestampMode(mode === 'list' ? 'list' : 'cards', true);
  _bindTimestampCards(document.getElementById('timestamp-cards'));
});
/* [END: TIMESTAMP-CARDS] */
