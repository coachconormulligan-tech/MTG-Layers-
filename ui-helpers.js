/* Shared UI helpers */
function _removeEl(id) { document.getElementById(id)?.remove(); }

function _createModalOverlay(id, closeFn) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.id = id;
  overlay.onclick = (e) => { if (e.target === overlay) closeFn(); };
  return overlay;
}
function _setupDrag(handle, cursor, onMove) {
  handle.classList.add('dragging');
  document.body.style.cursor = cursor;
  document.body.style.userSelect = 'none';
  function onUp() {
    handle.classList.remove('dragging');
    document.body.style.cursor = '';
    document.body.style.userSelect = '';
    document.removeEventListener('mousemove', onMove);
    document.removeEventListener('mouseup', onUp);
  }
  document.addEventListener('mousemove', onMove);
  document.addEventListener('mouseup', onUp);
}

/* A small dialog: a header with a close button, a body, a footer. Any dialog with the same overlay id is
   replaced. `html` is the modal's innerHTML and must hold a .modal-close button. Returns { modal, close }. */
function _openDialog(overlayId, modalClass, html, overlayClass, close = () => _removeEl(overlayId)) {
  _removeEl(overlayId);
  const overlay = _createModalOverlay(overlayId, close);
  if (overlayClass) overlay.classList.add(overlayClass);
  const modal = document.createElement('div');
  modal.className = modalClass;
  modal.innerHTML = html;
  modal.querySelector('.modal-close').addEventListener('click', close);
  overlay.appendChild(modal);
  document.body.appendChild(overlay);
  return { modal, close };
}

/* What a list on a card's row is called: "Target, Giant Growth". */
function _listName(what, permId) {
  return `aria-label="${escapeAttr(`${what}, ${(Battlefield.getPermById(permId) || {}).name || ''}`)}"`;
}

/* An icon from the sprite at the top of index.html (#i-<name>), drawn in the text colour. */
function uiIcon(name) {
  return `<svg class="ui-icon" aria-hidden="true"><use href="#i-${name}"></use></svg>`;
}

/* The ticket printed beside the stickers on the Unfinity sheets: for a sticker whose sheet is not known. */
function stickerTicketSvg() {
  return `<svg class="sticker-ticket" viewBox="-19 -22 38 44" aria-hidden="true">
    <g transform="rotate(20)">
      <path class="sticker-ticket-paper" d="M-12-17H-5A5 5 0 0 0 5-17H12V17H5A5 5 0 0 0-5 17H-12Z"/>
      <path class="sticker-ticket-line" d="M-9.4-14.4H-7.1A7.6 7.6 0 0 0 7.1-14.4H9.4V14.4H7.1A7.6 7.6 0 0 0-7.1 14.4H-9.4Z"/>
    </g>
  </svg>`;
}

/* The card's small image, from the card or its first face. */
function _smallImageUri(card) {
  return card.image_uris?.small || (card.card_faces && card.card_faces[0]?.image_uris?.small) || '';
}

/* One row of a Scryfall search result list (the sandbox's and the landing page's). */
/* A search result: the whole row adds the card (_bindSearchRows), the "+" only shows that it does. */
function _searchResultCardHtml(card, i, addTitle) {
  return `
    <div class="search-result-card" data-idx="${i}" role="button" tabindex="0" title="${addTitle}">
      <img src="${_smallImageUri(card)}" alt="${escapeAttr(card.name)}" loading="lazy" onerror="this.style.display='none'">
      <div class="search-result-info">
        <strong>${escapeHtml(card.name)}${_isTokenCard(card) ? '<span class="search-result-token-badge">Token</span>' : ''}</strong>
        <span class="search-result-type">${escapeHtml(card.type_line || '')}</span>
      </div>
      <span class="btn-add-card" aria-hidden="true">${uiIcon('plus')}</span>
    </div>`;
}

/* A new search is under way: the rows of the last one stay, dimmed, until its answer is there (no flicker while typing). */
function _searchBusy(results) {
  const rows = !!results.querySelector('.search-result-card');
  results.classList.toggle('search-busy', rows);
  if (!rows) results.innerHTML = '<div class="search-loading">Searching…</div>';
}

/* No rows: no such card, or no answer from Scryfall. */
function _searchEmpty(results, again) {
  if (!scryfallSearchFailed()) { results.innerHTML = '<div class="search-empty">No cards found</div>'; return; }
  results.innerHTML = '<div class="search-empty">Could not reach Scryfall.<button class="btn btn-sm search-again">Try again</button></div>';
  results.querySelector('.search-again').addEventListener('click', again);
}

/* The button that empties a search box, there while something is in it. */
function _bindSearchClear(input, clear) {
  const btn = input.parentElement.querySelector('.search-clear');
  btn.addEventListener('mousedown', (e) => e.preventDefault());   // (the box keeps the keyboard)
  btn.addEventListener('click', () => { clear(); input.focus(); });
}

function _bindSearchRows(root, cards, add) {
  root.classList.remove('search-busy');
  root.querySelectorAll('.search-result-card').forEach((row) => {
    const addThis = () => add(cards[parseInt(row.dataset.idx)]);
    row.addEventListener('mousedown', (e) => e.preventDefault());   // (nor does pressing a row close it)
    row.addEventListener('click', addThis);
    row.addEventListener('keydown', (e) => {
      if (e.key !== 'Enter' && e.key !== ' ') return;
      e.preventDefault();
      addThis();
    });
  });
}

/* Show / hide the dependency-reason popup attached to a '?' button.
   Clicking the same button a second time dismisses the popup (toggle). */
function showDepReasonPopup(btn) {
  const existing = document.getElementById('dep-reason-popup');
  if (existing) {
    const wasThisBtn = existing.dataset.srcBtn === btn.dataset.reason;
    existing.remove();
    if (wasThisBtn) return; // toggle off
  }

  const reason = btn.dataset.reason || '';
  const isLoop = btn.dataset.isLoop === 'true';
  const popup = document.createElement('div');
  popup.id = 'dep-reason-popup';
  popup.className = 'dep-reason-popup';
  popup.dataset.srcBtn = reason;
  const title = btn.dataset.title || (isLoop ? 'Why is this a dependency loop?' : 'Why is this a dependency?');
  popup.innerHTML = `<div class="dep-reason-popup-title">${escapeHtml(title)}</div>
    <div class="dep-reason-popup-text">${escapeHtml(capitalizeFirst(reason))}</div>`;
  document.body.appendChild(popup);
  sayAloud(title + ' ' + capitalizeFirst(reason));

  // Below the button, from its left edge; above it where the window ends sooner, and never outside the window (a phone's page does not scroll)
  const at = btn.getBoundingClientRect(), box = popup.getBoundingClientRect();
  const lowest = window.innerHeight - box.height - 8, above = at.top - box.height - 4;
  const top = at.bottom + 4 <= lowest ? at.bottom + 4 : above >= 8 ? above : Math.max(8, lowest);
  popup.style.left = `${Math.max(8, Math.min(at.left, document.documentElement.clientWidth - box.width - 8)) + window.scrollX}px`;
  popup.style.top = `${top + window.scrollY}px`;

  // Close on outside click
  setTimeout(() => {
    document.addEventListener('click', function _closeDep(e) {
      if (!popup.contains(e.target) && e.target !== btn) {
        popup.remove();
        document.removeEventListener('click', _closeDep);
      }
    });
  }, 0);
}

function simplifyReason(reason) {
  return reason.replace(/CR \d+\.\d+[a-z]?/g, '').replace(/\s{2,}/g, ' ').trim() || reason;
}

/* [KEY: HELPERS] */
/* Strip MTG reminder text (text in parentheses) from oracle text.
   Lines that become empty after stripping are removed. */
function _stripReminderText(text) {
  return (text || '').split('\n').map(line =>
    line.replace(/\([^)]+\)/g, '').replace(/\s+/g, ' ').trim()
  ).filter(Boolean).join('\n');
}

/* The knob and track of a switch, drawn from the aria-checked of the button it is in. */
const SWITCH_HTML = '<span class="switch" aria-hidden="true"></span>';

/* Universal data-tooltip handler — appended to <body> so it escapes overflow
   clipping on any panel. Call _initDataTooltip() once on DOMContentLoaded. */
function _initDataTooltip() {
  const el = document.createElement('div');
  el.id = 'data-tooltip';
  el.style.cssText = 'position:fixed;z-index:99999;pointer-events:none;display:none;' +
    'background:var(--surface2);color:var(--text);border:1px solid var(--border-hl);' +
    'border-radius:4px;padding:6px 8px;font-size:11px;line-height:1.4;' +
    'max-width:300px;white-space:normal;box-shadow:0 4px 16px rgba(0,0,0,.35);';
  document.body.appendChild(el);

  document.addEventListener('mouseover', e => {
    const target = e.target.closest('[data-tooltip]');
    if (!target) return;
    el.textContent = target.dataset.tooltip;
    el.style.display = 'block';
    _positionDataTooltip(el, target);
  });
  document.addEventListener('mouseout', e => {
    const target = e.target.closest('[data-tooltip]');
    if (target) el.style.display = 'none';
  });
  document.addEventListener('mousemove', e => {
    if (el.style.display === 'none') return;
    const target = e.target.closest('[data-tooltip]');
    if (target) _positionDataTooltip(el, target);
  });
}

function _positionDataTooltip(tip, anchor) {
  const rect = anchor.getBoundingClientRect();
  const tipW = tip.offsetWidth || 300;
  const tipH = tip.offsetHeight || 40;
  let left = rect.left;
  let top = rect.bottom + 4;
  // Clamp right edge
  if (left + tipW > window.innerWidth - 8) left = window.innerWidth - tipW - 8;
  if (left < 4) left = 4;
  // Flip above if too close to bottom
  if (top + tipH > window.innerHeight - 8) top = rect.top - tipH - 4;
  tip.style.left = left + 'px';
  tip.style.top = top + 'px';
}

/* Standard modal wrapper: header (title + ×) + body + optional footer.
   Caller is responsible for escaping `title` / passing HTML in `body` and `footer`. */
function _modalShell({ title, closeFn, body, footer, bodyId, footerId }) {
  const bodyIdAttr = bodyId ? ` id="${bodyId}"` : '';
  const footerHtml = footer != null ? `<div class="modal-footer"${footerId ? ` id="${footerId}"` : ''}>${footer}</div>` : '';
  return `<div class="modal">
    <div class="modal-header">
      <h3>${title}</h3>
      <button class="modal-close" aria-label="Close" onclick="${closeFn}()">${uiIcon('close')}</button>
    </div>
    <div class="modal-body"${bodyIdAttr}>${body}</div>
    ${footerHtml}
  </div>`;
}

/* Render one row in a modal target picker. `onClick` is the JS string for the row's
   onclick attribute. `idForClick` lets the caller bind selection to a different id
   than perm.id (used by the mutate-stack picker, where one stack maps to many ids). */
function _renderPermItem(perm, finalStates, { onClick, selectedId, selectedClass = 'modal-target-selected', idForClick } = {}) {
  const fs = finalStates.get(perm.id);
  const name = _stateName(fs, perm);
  let typeLineHtml;
  if (fs && typeof _buildTypeLineHtml === 'function') {
    typeLineHtml = _buildTypeLineHtml(fs);
  } else {
    const sups = [...(perm.printedSupertypes || []), ...(perm.printedTypes || [])];
    const subs = perm.printedSubtypes || [];
    typeLineHtml = escapeHtml(subs.length ? sups.join(' ') + ' — ' + subs.join(' ') : sups.join(' '));
  }
  const sel = (idForClick != null ? idForClick : perm.id) === selectedId ? selectedClass : '';
  const img = perm.imageUri ? `<img src="${escapeAttr(perm.imageUri)}" alt="">` : '';
  return `<div class="modal-perm-item ${sel}" role="button" tabindex="0" onclick="${onClick}">${img}<div class="perm-info"><div class="perm-name">${escapeHtml(name)}</div><div class="perm-type">${typeLineHtml}</div></div></div>`;
}

/* Toggle a selected-class on a single .modal-perm-item within a modal scope. */
function _selectOneOf(overlayId, el, selectedClass) {
  document.querySelectorAll(`#${overlayId} .modal-perm-item`).forEach(item => item.classList.remove(selectedClass));
  el.classList.add(selectedClass);
}

function escapeHtml(str) {
  if (!str) return '';
  const el = document.createElement('span');
  el.textContent = str;
  return el.innerHTML;
}
/* Capitalize the first letter of a user-facing string (UI style rule: every
   sentence presented to the user starts with a capital). Only the leading
   character is touched, and only if it's a lowercase letter — strings that
   begin with a symbol/number (e.g. "+1/+1", "{T}: ...") are left untouched so
   we never wrongly uppercase a mid-phrase word. Apply at render boundaries,
   after any _replaceThisCard / _replaceYouControl / simplifyReason substitution. */
function capitalizeFirst(str) {
  if (str == null) return str;
  const s = String(str);
  return s.charAt(0).toUpperCase() + s.slice(1);
}
function escapeAttr(str) {
  return (str || '').replace(/"/g, '&quot;').replace(/'/g, '&#39;');
}

/* In-app confirm dialog. Replaces native confirm() for destructive actions.
   message: plain text to display.  onConfirm: called if user clicks Confirm. */
function confirmAction(message, onConfirm) {
  const { modal, close } = _openDialog('confirm-action-overlay', 'modal confirm-modal', `
    <div class="modal-header">
      <h3>Confirm</h3>
      <button class="modal-close" aria-label="Close">${uiIcon('close')}</button>
    </div>
    <div class="modal-body">
      <p class="confirm-message">${escapeHtml(message)}</p>
    </div>
    <div class="modal-footer">
      <button class="btn btn-danger btn-sm" id="confirm-action-ok">Confirm</button>
      <button class="btn btn-sm" id="confirm-action-cancel">Cancel</button>
    </div>`);

  modal.querySelector('#confirm-action-cancel').addEventListener('click', close);
  modal.querySelector('#confirm-action-ok').addEventListener('click', () => { close(); onConfirm(); });
  modal.querySelector('#confirm-action-ok').focus();
}
/* [END: HELPERS] */

/* [KEY: SYMBOLS]
   Mana and cost symbols drawn as on a card: "{2}{U}", "{T}", "{W/U}" become
   Scryfall's own symbol pictures. If a picture cannot be loaded the braces
   are written back, so the text is never lost. Display only. */
const SYMBOL_RE = /\{([A-Za-z0-9\u221E\u00BD\/]{1,6})\}/g;
function _symbolUrl(code) {
  const c = code.toUpperCase().replace(/\//g, '').replace('\u221E', 'INFINITY').replace('\u00BD', 'HALF');
  return 'https://svgs.scryfall.io/card-symbols/' + encodeURIComponent(c) + '.svg';
}
/* The cost of a loyalty ability as a planeswalker prints it: a shield that points up for plus, down for minus, and is level at 0. */
const LOYALTY_SHAPE = {
  '+': ['M32 3 58 11Q55 24 62 38 32 31 2 38 9 24 6 11Z', 30],
  '\u2212': ['M2 6Q32 13 62 6 55 20 58 33L32 41 6 33Q9 20 2 6Z', 27],
  '': ['M3 8Q32 3 61 8 54 22 61 36 32 41 3 36 10 22 3 8Z', 29.5],
};
function loyaltyHtml(sign, n) {
  const kind = !sign || sign === '+' ? sign || '' : '\u2212', [path, y] = LOYALTY_SHAPE[kind];
  return `<svg class="loyalty-cost" viewBox="0 0 64 44" role="img" aria-label="${kind}${n}"><path d="${path}"></path><text x="32" y="${y}">${kind}${n}</text></svg>`;
}
/* "[0]: …" anywhere, "+2: …" where a line or a quote begins. */
const LOYALTY_RE = /\[([+\-\u2212\u2013]?)(\d+|X)\](?=:)|(^\s*|["\u201C])(?:([+\-\u2212\u2013])(\d+|X)|(0))(?=: )/g;
function _loyaltyCosts(html) {
  return html.replace(LOYALTY_RE, (m, sign, n, before = '', sign2, n2, zero) => before + (n ? loyaltyHtml(sign, n) : zero ? loyaltyHtml('', 0) : loyaltyHtml(sign2, n2)));
}

/* For text that is already HTML-escaped. */
function symbolsHtml(html) {
  return _loyaltyCosts(String(html || '')).replace(SYMBOL_RE, (m, code) =>
    `<img class="card-symbol" src="${_symbolUrl(code)}" alt="${m}" title="${m}" onerror="this.replaceWith(this.alt)">`);
}
/* For a part of the page that is already drawn: every "{...}" and loyalty cost in its text. */
function drawSymbols(root) {
  if (!root) return;
  const walker = document.createTreeWalker(root, NodeFilter.SHOW_TEXT);
  const nodes = [];
  while (walker.nextNode()) {
    const n = walker.currentNode;
    if (n.nodeValue.indexOf('{') < 0 && n.nodeValue.search(LOYALTY_RE) < 0) continue;
    if (n.parentElement?.closest('textarea, select, option, script, style, input, [contenteditable]')) continue;
    nodes.push(n);
  }
  for (const n of nodes) {
    const html = symbolsHtml(escapeHtml(n.nodeValue));
    if (!/<(?:img|svg)/.test(html)) continue;
    const span = document.createElement('span');
    span.innerHTML = html;
    n.replaceWith(...span.childNodes);
  }
}
/* [END: SYMBOLS] */
