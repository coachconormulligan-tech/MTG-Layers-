/* ui-tour.js — First-visit hint + spotlight tour of the sandbox.

   The hint is one line at the foot of the board the first time a player reaches the sandbox (from examineFinalState in
   ui-landing.js) and offers a quick tour, which is also in Options: a spotlight walks through the major features; any
   click or keypress advances, Escape ends. */

/* [KEY: TOUR] */
const WELCOME_KEY = 'layerInspector.welcomed.v1';

/* The first time a player reaches the sandbox: one line at the foot of the board, beside it and not over it, which goes for
   good once a card has been pressed (pressCard) or it is closed. */
function maybeShowFirstHint() {
  let seen = false;
  try { seen = !!localStorage.getItem(WELCOME_KEY); } catch (e) { seen = true; }
  if (seen || document.getElementById('first-hint')) return;
  const hint = document.createElement('div');
  hint.id = 'first-hint';
  hint.className = 'first-hint';
  hint.setAttribute('role', 'status');
  hint.innerHTML = `<span>${isPhoneLayout() ? 'Press a card to see it. Hold it for more.' : 'Choose a card to see what changes it.'}</span>
    <button class="btn btn-sm" onclick="startSandboxTour()">Take the tour</button>
    <button class="modal-close" aria-label="Close" onclick="dropFirstHint()">${uiIcon('close')}</button>`;
  document.querySelector('.battlefield-section').appendChild(hint);
}

function dropFirstHint() {
  const hint = document.getElementById('first-hint');
  if (!hint) return;
  hint.remove();
  try { localStorage.setItem(WELCOME_KEY, '1'); } catch (e) { /* ignore */ }
}

/* Each step: a selector for the element to spotlight, the caption, and optional padding (px) around the
   highlight. `on` is the layout it is for, where the other has its own. Missing selectors are skipped at runtime. */
const TOUR_STEPS = [
  { sel: '.search-section', on: 'wide', text: 'Search for cards here, then choose a result to add it to the battlefield.' },
  { sel: '.bf-add-card', on: 'phone', text: 'Add a card here. It goes to the zone you are looking at.' },
  { sel: '#battlefield', on: 'phone', text: 'Your cards live on the battlefield. Press one to see it. Hold it for what you can do with it, or carry it onto another card to attach it or target it.', pad: 8 },
  { sel: '#battlefield', on: 'wide', text: 'Your cards live on the battlefield. Choose one to inspect how every layer affects it, and hold one over another to attach it or target it.', pad: 8 },
  { sel: '#layer-strip', on: 'phone', text: 'The card you chose: what it is now, and the layers that changed it. Pull this down to read the layers and to use its abilities, and back up for the board.' },
  { sel: '.right-panel', on: 'wide', text: 'Examine the layer-by-layer changes here. Each CR 613 layer is shown in order, ending with the final characteristics.' },
  { sel: '#timestamp-head', on: 'phone', text: 'Pull this up for the timestamps. Move a card to change which effect applies first: the board updates at once.' },
  { sel: '#timestamp-section', on: 'wide', text: 'Drag cards in Timestamp order to change which effect applies first. The board updates automatically.' },
  { sel: '#zone-picker', text: "Choose the zone to look at here: the battlefield, graveyard, exile, command zone or library." },
  { sel: '.player-tab.active', on: 'phone', text: "Life total, cards in hand, whose turn it is, poison counters, the monarch and more are behind the player's name. Press it to change them. Press another player's name to look at their side." },
  { sel: '.player-tab.active', on: 'wide', text: "Life total, cards in hand, whose turn it is, poison counters, the monarch and more are behind the player's name. Click it to change them. Click another player's name to look at their side." },
  { sel: '.board-actions', text: 'Undo a change, or press the gear for the options: save, open and share your board, and change how it is shown.' },
  { sel: 'a.header-icon-button[href="#tutorial"]', on: 'wide', text: 'Open the full written tutorial and practice scenarios any time from here.' },
];

function startSandboxTour() {
  if (document.getElementById('tour-overlay')) return;
  dropFirstHint();

  let i = 0;
  const steps = TOUR_STEPS.filter(s => !s.on || (s.on === 'phone') === isPhoneLayout());
  showPhoneView('board');

  const overlay = document.createElement('div');
  overlay.id = 'tour-overlay';
  overlay.className = 'tour-overlay';
  overlay.innerHTML = `
    <div class="tour-spotlight" id="tour-spotlight"></div>
    <div class="tour-caption" id="tour-caption">
      <div class="tour-caption-text" id="tour-caption-text"></div>
      <div class="tour-caption-foot">
        <span class="tour-progress" id="tour-progress"></span>
        <span class="tour-hint">${isPhoneLayout() ? 'Tap to continue' : 'Click or press any key to continue'}</span>
      </div>
    </div>`;
  document.body.appendChild(overlay);

  function cleanup() {
    overlay.remove();
    window.removeEventListener('resize', position);
    document.removeEventListener('keydown', onKey, true);
    showPhoneView('board');
  }
  overlay._end = cleanup;

  function next() {
    i++;
    if (i >= steps.length) { cleanup(); return; }
    position();
  }

  function onKey(e) {
    e.preventDefault();
    e.stopPropagation();
    if (e.key === 'Escape') { cleanup(); return; }
    next();
  }

  function position() {
    // Skip any steps whose target isn't present.
    while (i < steps.length && !document.querySelector(steps[i].sel)) i++;
    if (i >= steps.length) { cleanup(); return; }

    const step = steps[i];
    const el = document.querySelector(step.sel);
    const pad = step.pad ?? 6;
    el.scrollIntoView({ block: 'nearest' });   // at once: its place is measured next

    // (No taller than the screen: on a phone a panel runs on below it, and the caption needs room.)
    const box = el.getBoundingClientRect();
    const height = Math.min(box.height, window.innerHeight * .55);
    const r = { top: box.top, left: box.left, width: box.width, height, bottom: box.top + height };
    const spot = document.getElementById('tour-spotlight');
    spot.style.top = (r.top - pad) + 'px';
    spot.style.left = (r.left - pad) + 'px';
    spot.style.width = (r.width + pad * 2) + 'px';
    spot.style.height = (r.height + pad * 2) + 'px';

    document.getElementById('tour-caption-text').textContent = step.text;
    document.getElementById('tour-progress').textContent = `${i + 1} of ${steps.length}`;

    // Place the caption below the highlight, flipping above / clamping to the viewport.
    const cap = document.getElementById('tour-caption');
    cap.style.visibility = 'hidden';
    cap.style.top = '0px';
    cap.style.left = '0px';
    requestAnimationFrame(() => {
      const cw = cap.offsetWidth;
      const ch = cap.offsetHeight;
      let top = r.bottom + pad + 12;
      if (top + ch > window.innerHeight - 8) top = r.top - pad - 12 - ch;
      if (top < 8) top = 8;
      let left = r.left;
      if (left + cw > window.innerWidth - 8) left = window.innerWidth - cw - 8;
      if (left < 8) left = 8;
      cap.style.top = top + 'px';
      cap.style.left = left + 'px';
      cap.style.visibility = 'visible';
    });
  }

  overlay.addEventListener('click', next);
  document.addEventListener('keydown', onKey, true); // capture so global shortcuts don't fire
  window.addEventListener('resize', position);
  position();
}
/* [END: TOUR] */
