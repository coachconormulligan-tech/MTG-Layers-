/* ui-tour.js — First-visit welcome popup + spotlight tour of the sandbox.

   The welcome popup appears once, the first time a player reaches the sandbox (from examineFinalState in
   ui-landing.js), and offers a quick tour: a spotlight walks through the major features; any click or
   keypress advances, Escape ends. */

/* [KEY: TOUR] */
const WELCOME_KEY = 'layerInspector.welcomed.v1';

/* Show the welcome popup the first time only; the flag is set at once so a refresh mid-tour doesn't re-prompt. */
function maybeShowWelcomePopup() {
  let seen = false;
  try { seen = !!localStorage.getItem(WELCOME_KEY); } catch (e) { seen = true; }
  if (seen) return;
  try { localStorage.setItem(WELCOME_KEY, '1'); } catch (e) { /* ignore */ }
  _showWelcomePopup();
}

function _showWelcomePopup() {
  if (document.getElementById('welcome-overlay')) return;

  const { modal, close } = _openDialog('welcome-overlay', 'modal welcome-modal', `
    <div class="modal-header">
      <h3>Welcome to Layer Inspector</h3>
      <button class="modal-close" aria-label="Close">${uiIcon('close')}</button>
    </div>
    <div class="modal-body">
      <p>This is the sandbox, where you build a board and watch every continuous effect resolve layer by layer.</p>
      <p>Would you like a quick tour of the main features?</p>
    </div>
    <div class="modal-footer">
      <button class="btn btn-primary btn-sm" id="welcome-tour-btn">Yes, show me around</button>
      <button class="btn btn-sm" id="welcome-skip-btn">No thanks</button>
    </div>`, 'welcome-overlay');

  const tourBtn = modal.querySelector('#welcome-tour-btn');
  modal.querySelector('#welcome-skip-btn').addEventListener('click', close);
  tourBtn.addEventListener('click', () => { close(); startSandboxTour(); });
  tourBtn.focus();
}

/* Each step: a selector for the element to spotlight, the caption, and optional padding (px) around the
   highlight. Missing selectors are skipped at runtime. */
const TOUR_STEPS = [
  { sel: '.search-section', view: 'cards', text: 'Search for cards here, then choose a result to add it to the battlefield.' },
  { sel: '#battlefield', view: 'board', text: 'Your cards live on the battlefield. Choose one to inspect how every layer affects it, and hold one over another to attach it or target it.', pad: 8 },
  { sel: '.right-panel', view: 'layers', text: 'Examine the layer-by-layer changes here. Each CR 613 layer is shown in order, ending with the final characteristics.' },
  { sel: '#timestamp-section', view: 'cards', text: 'Drag cards in Timestamp order to change which effect applies first. The board updates automatically.' },
  { sel: '#zone-picker', view: 'board', text: "Choose the zone to look at here: the battlefield, graveyard, exile, command zone or library. The tabs below it choose the player." },
  { sel: '.board-actions', view: 'board', text: 'Undo a change, or open Options to save, open and share your board and to change how it is shown.' },
  { sel: 'a.header-icon-button[href="#tutorial"]', text: 'Open the full written tutorial and practice scenarios any time from here.' },
];

function startSandboxTour() {
  if (document.getElementById('tour-overlay')) return;

  let i = 0;
  const steps = TOUR_STEPS.filter(s => s.view || !isPhoneLayout());   // (a phone hides the header here)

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
    if (isPhoneLayout() && step.view) showPhoneView(step.view);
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
