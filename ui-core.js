/* [KEY: INIT] */
document.addEventListener('DOMContentLoaded', () => {
  _loadTypeCatalog();
  _initDataTooltip();
  bindSearchUI();
  bindLandingUI();
  initPanelResize();
  bindCardDrag();

  // A shared-board link (#board=) goes straight to the sandbox; any other arrival opens the landing page,
  // which defers the board restore until "Examine final state" (examineFinalState in ui-landing.js).
  if (_getBoardPayloadFromUrl()) {
    _restoreFromUrlOrAutosave();
    renderAll();
  } else {
    showLandingPage();
  }

  // Global Escape dismissal: the topmost open overlay or floating popup.
  document.addEventListener('keydown', (e) => {
    if (e.key !== 'Escape') return;

    if (dismissTopmost()) return;
    if (document.getElementById('search-results')?.children.length) closeSearch();
    else if (isPhoneLayout() && _phoneView !== 'board') showPhoneView('board');
  });

  // Keyboard shortcuts (ignored while typing in a field or when a modal is open).
  document.addEventListener('keydown', (e) => {
    if (e.key === 'Escape') return; // handled above
    if (e.altKey) return;
    const withCmd = e.ctrlKey || e.metaKey;
    const isUndoKey = withCmd && (e.key === 'z' || e.key === 'Z' || e.key === 'y' || e.key === 'Y');
    if (withCmd && !isUndoKey) return;
    // Don't act on the hidden sandbox while the landing page is up.
    if (document.body.classList.contains('landing-active')) return;
    const t = e.target;
    // A range slider or a checkbox takes no typing, so shortcuts still work after using one.
    const typing = t && ((t.tagName === 'INPUT' && !/^(?:range|checkbox|radio|button)$/.test(t.type)) || t.tagName === 'TEXTAREA' || t.tagName === 'SELECT' || t.isContentEditable);
    if (typing) return;
    // Not while a modal overlay is open (Escape is the way out of those).
    if (_visibleOverlays().length) return;

    if (isUndoKey) {
      e.preventDefault();
      if (e.key === 'y' || e.key === 'Y' || e.shiftKey) redoBoard(); else undoBoard();
      return;
    }

    switch (e.key) {
      case '/':
        e.preventDefault();
        startCardSearch();
        document.getElementById('card-search-input').select();
        break;
      case 'c': case 'C':
        e.preventDefault();
        clearBoard();
        break;
      case 'h': case 'H':
        e.preventDefault();
        toggleHideAbilityPerms();
        break;
      case '?':
        e.preventDefault();
        openShortcutsHelp();
        break;
      case 'Delete': case 'Backspace':
        // Remove the selected card (Undo brings it back)
        { const sel = Battlefield.inspectedId && Battlefield.getPermById(Battlefield.inspectedId), zone = zoneSelection();
          if (sel || zone) e.preventDefault();
          if (sel) { closeCardMenu(); removePermanent(sel.id); }
          else if (zone) { closeCardMenu(); removeZoneCard(zone.key); } }
        break;
      case 't': case 'T': case 'f': case 'F': case 'a': case 'A': case 'b': case 'B':
        // The selected card's menu items (ui-card-menu.js)
        if (cardMenuShortcut(e.key)) e.preventDefault();
        break;
    }
  });
});

/* Close what lies on top: a small floating popup, the menu, or the last pop-up opened (as a press beside it does).
   Returns whether there was one. For Escape, and for the browser's Back (ui-nav.js). */
function dismissTopmost() {
  const tour = document.getElementById('tour-overlay');
  if (tour) { tour._end(); return true; }
  const dep = document.getElementById('dep-reason-popup');
  if (dep) { dep.remove(); return true; }
  if (closeCardMenu()) return true;
  const topVisible = _visibleOverlays().pop();
  if (topVisible) topVisible.click();
  return !!topVisible;
}

/* Modal overlays that are showing, bottom to top. */
function _visibleOverlays() {
  return [...document.querySelectorAll('.modal-overlay')].filter(el => getComputedStyle(el).display !== 'none');
}

/* Discoverable keyboard-shortcuts reference (opened with "?"). */
function openShortcutsHelp() {
  const overlayId = 'shortcuts-help-overlay';
  if (document.getElementById(overlayId)) return;
  const rows = [
    ['/', 'Card search'],
    ['Arrow keys', 'From card to card, once Tab has reached the board'],
    ['Enter', 'Choose that card, or open its menu if it is chosen'],
    ['Shift+F10', 'Open the menu of that card (or the menu key)'],
    ['c', 'Clear the board'],
    ['h', 'Show or hide fired abilities'],
    ['t', 'Tap or untap the selected card'],
    ['f', 'Transform the selected card'],
    ['a', 'Mark the selected creature as attacking'],
    ['b', 'Mark the selected creature as blocking'],
    ['Delete', 'Remove the selected card'],
    ['Ctrl+Z', 'Undo the last change to the board (Cmd+Z on a Mac)'],
    ['Ctrl+Shift+Z', 'Redo (or Ctrl+Y)'],
    ['Esc', 'Close a dialog or clear search'],
  ];
  _openDialog(overlayId, 'modal shortcuts-help-modal', `
    <div class="modal-header">
      <h3>Keyboard shortcuts</h3>
      <button class="modal-close" aria-label="Close">${uiIcon('close')}</button>
    </div>
    <div class="modal-body">
      <table class="shortcuts-help-table">
        ${rows.map(([k, d]) => `<tr><td><kbd>${escapeHtml(k)}</kbd></td><td>${escapeHtml(d)}</td></tr>`).join('')}
      </table>
    </div>`);
}

function _doRenderAll() {
  // Whatever just changed, a creature that changed controller or stopped being a creature has left combat (CR 506.4), as in a reloaded board.
  // And a "for as long as …" effect whose duration stopped being true is over (CR 611.2b).
  // And a permanent that became a copy, or stopped being one, has that card's effects and pickers (CR 707.2).
  Battlefield.syncCopies();
  Battlefield.syncDurations();
  Battlefield.syncRing();
  Battlefield.syncEmblems();
  drawEmblemPictures();
  Battlefield.syncPairs();
  Battlefield.syncLabels();
  // And an Aura or Equipment that can't stay on what it is attached to falls off (CR 704.5m, n, p), whichever player's tab is open.
  const fell = Battlefield.syncAttached();
  if (fell.length) _showSBAToast(fell.join(' '));
  Battlefield.syncCombat();
  renderPlayerTabs();
  renderBattlefield();
  renderZonePicker();
  renderTimestampPanel();
  renderTimestampCards();
  renderInspector();
  renderLayerStrip();
  renderCounterPanel();     // (these two only while their pop-up is open)
  renderGameStatePanel();
  syncSearchPlace();
  decorateTargetPicks();   // "Pick" buttons beside the target lists (ui-targeting.js)
  markMissingTargets();
  refreshCardDrag();
  document.getElementById('card-menu')?._draw();   // (a switch in it may have changed what the card asks)
  _afterRender.splice(0).forEach(fn => fn());
}

/* Done once the board has next been drawn (renderAll draws a moment later). */
const _afterRender = [];
function afterRender(fn) { _afterRender.push(fn); }

/* Lightweight selection change: refresh the inspector and timestamp panel without re-evaluating
   the board or rebuilding the battlefield grid. `zoneSel` is a selected card of another zone, { key, card }
   (selectZoneCard, ui-zones.js), and then id is null. */
function selectInspected(id, zoneSel) {
  if ((zoneSel ? zoneSel.key : id) !== (_zoneSel ? _zoneSel.key : Battlefield.inspectedId)) {
    _openLayers.clear();
    if (isPhoneLayout()) document.getElementById('inspector').scrollTop = 0;
  }
  Battlefield.inspectedId = id;
  _zoneSel = zoneSel || null;
  if (_undoNow && !_undoTimer) _undoNow.sel = id;   // Undo comes back to the card that was selected

  // Toggle the selected classes on the existing nodes (and their mutate-stack wrapper); no rebuild.
  const mark = (el, on) => {
    el.classList.toggle('bf-card-selected', on);
    el.closest('.bf-mutate-stack')?.classList.toggle('bf-mutate-stack-selected', on);
  };
  const key = zoneSel ? zoneSel.key : id;
  document.querySelectorAll('#battlefield .bf-card-selected').forEach(el => mark(el, false));
  if (key) document.querySelectorAll(`#battlefield .bf-card[data-id="${CSS.escape(key)}"]`).forEach(el => mark(el, true));

  renderInspector();
  renderLayerStrip();
  renderTimestampPanel();
  renderTimestampCards();
  decorateTargetPicks();
}

function _showProcessingBar() {
  let bar = document.getElementById('processing-bar');
  if (!bar) {
    bar = document.createElement('div');
    bar.id = 'processing-bar';
    document.body.appendChild(bar);
  }
  bar.style.display = 'block';
}

function _hideProcessingBar() {
  const bar = document.getElementById('processing-bar');
  if (bar) bar.style.display = 'none';
}

/* Draw the board, in the next frame: however often it is asked for until then, it is drawn once. The bar at the top is shown
   only where drawing takes long enough to be noticed (a very big board), as it did the last time. */
let _renderAsked = false, _lastRenderMs = 0;
function renderAll() {
  if (_renderAsked) return;
  _renderAsked = true;
  const draw = () => {
    _renderAsked = false;
    const start = performance.now();
    _doRenderAll();
    _autosaveBoard();
    _undoWatch();
    _hideProcessingBar();
    _lastRenderMs = performance.now() - start;
  };
  if (_lastRenderMs < 150) { requestAnimationFrame(draw); return; }
  _showProcessingBar();
  requestAnimationFrame(() => requestAnimationFrame(draw));
}

/* ─── Scryfall type-catalog warning ───
   TypeCatalog.init() (data.js) reports whether the type catalogs arrived. Without them the parser cannot
   recognise subtypes and silently mis-parses cards, so a failure shows a dismissible banner with Retry. */
function _loadTypeCatalog() {
  // Types found on an earlier visit count at once, before any board is restored.
  applySavedTypeUpdate(_typeUpdateStore);
  TypeCatalog.onTypesChanged = _rereadBoardForTypes;
  return TypeCatalog.init().then(ok => {
    if (!ok) { _showCatalogWarning(); return false; }
    _hideCatalogWarning();
    learnWaitingTypes();
    _reparseBoardAfterCatalogLoad();
    _updateTypesInBackground();
    return true;
  });
}

// Where updateTypesFromScryfall (cards-types.js) keeps a day's answer: this browser.
const TYPE_UPDATE_KEY = 'layer-inspector-type-update';
const _typeUpdateStore = {
  read() { try { return JSON.parse(localStorage.getItem(TYPE_UPDATE_KEY)); } catch (e) { return null; } },
  write(value) { try { localStorage.setItem(TYPE_UPDATE_KEY, JSON.stringify(value)); } catch (e) { /* storage blocked */ } },
};

function _updateTypesInBackground() { return updateTypesFromScryfall(_typeUpdateStore); }

/* A type was learned (cards-types.js). A changeling has it at the next evaluation; a card
   whose words name it is read again, once no pop-up is open (it holds the ids a restore
   replaces) and no board is loading. */
let _rereadTimer = null;
let _rereadTypes = [];
function _rereadBoardForTypes(changed) {
  Battlefield._invalidate();
  _rereadTypes.push(...changed.map(c => c.type));
  clearTimeout(_rereadTimer);
  _rereadTimer = setTimeout(function whenIdle() {
    const popupOpen = document.getElementById('card-menu') || cardDragOn() || [...document.querySelectorAll('.modal-overlay')].some(el => el.getClientRects().length);
    if (popupOpen || _restoreInProgress || _urlRestoreInFlight) { _rereadTimer = setTimeout(whenIdle, 1000); return; }
    const types = _rereadTypes.splice(0);
    const board = JSON.stringify(Battlefield.serialize()).toLowerCase();
    // (The stem finds the plurals: Skelf in "skelves", Glaxy in "glaxies".)
    const named = types.some(t => board.includes(t.toLowerCase().slice(0, Math.max(1, t.length - (t.length > 3 ? 2 : 0)))));
    if (named) _reparseBoardAfterCatalogLoad();
    renderAll();
  }, 50);
}

function _reparseBoardAfterCatalogLoad() {
  if (_restoreInProgress || _urlRestoreInFlight) return;
  const data = Battlefield.serialize();
  if (!_boardHasContent(data)) return;
  _restoreFromData(data);
  renderAll();
}

function _showCatalogWarning() {
  let el = document.getElementById('catalog-warning');
  if (!el) {
    el = document.createElement('div');
    el.id = 'catalog-warning';
    el.className = 'catalog-warning';
    el.setAttribute('role', 'alert');
    el.innerHTML =
      '<span class="catalog-warning-text"><strong>Could not connect to Scryfall.</strong> ' +
      'The card type lists saved with the site are in use, so types from newer sets may be missed.</span>' +
      '<button type="button" class="btn catalog-warning-retry">Retry</button>' +
      '<button type="button" class="btn btn-ghost catalog-warning-dismiss">Dismiss</button>';
    el.querySelector('.catalog-warning-retry').addEventListener('click', _retryTypeCatalog);
    el.querySelector('.catalog-warning-dismiss').addEventListener('click', _hideCatalogWarning);
    document.body.appendChild(el);
  }
  const btn = el.querySelector('.catalog-warning-retry');
  btn.disabled = false;
  btn.textContent = 'Retry';
}

function _hideCatalogWarning() { _removeEl('catalog-warning'); }

function _retryTypeCatalog() {
  const btn = document.querySelector('#catalog-warning .catalog-warning-retry');
  if (btn) { btn.disabled = true; btn.textContent = 'Retrying'; }
  _loadTypeCatalog();
}

/* ─── Undo / redo ───
   The board is saved whole after every change (the same data as the autosave and Download), so Undo is
   "restore the board before this change". Selecting a card or switching the player tab is no change.
   In memory only: a reload starts a new history. */
const UNDO_LIMIT = 40;
// Each step is the whole board, so a big board makes big steps (Mistform Sliver activated a few hundred
// times: 20 MB a step, 40 of them crashed the tab). Older steps are dropped past this many characters.
const UNDO_MAX_CHARS = 40e6;
let _undoPast = [], _undoFuture = [];
let _undoNow = null;            // { json, sel }: the board as it stands
let _undoTimer = null;

function _undoRead() {
  const data = Battlefield.serialize();
  const sel = data.inspectedId || null;
  delete data.inspectedId; delete data.activePlayerId;
  return { json: JSON.stringify(data), sel };
}

/* Take note of the board if it changed. Safe to call often. */
function _undoNote() {
  clearTimeout(_undoTimer); _undoTimer = null;
  if (_restoreInProgress || _urlRestoreInFlight) return;
  let cur;
  try { cur = _undoRead(); } catch (e) { return; }
  if (_undoNow && _undoNow.json === cur.json) { _undoNow.sel = cur.sel; return; }
  if (_undoNow) {
    _undoPast.push(_undoNow);
    if (_undoPast.length > UNDO_LIMIT) _undoPast.shift();
    let chars = 0;
    for (const s of _undoPast) chars += s.json.length;
    while (_undoPast.length > 1 && chars > UNDO_MAX_CHARS) chars -= _undoPast.shift().json.length;
    _undoFuture.length = 0;   // (emptied, not replaced: undoBoard and redoBoard have already handed it to _undoGo)
  }
  _undoNow = cur;
  _renderUndoButtons();
}

/* The board is about to be replaced from the start page: the one there now, or the saved one when none is open yet, is an Undo away. */
function _keepBoardForUndo() {
  if (_undoNow) { _undoNote(); return; }
  try {
    const data = JSON.parse(localStorage.getItem(AUTOSAVE_KEY));
    if (!data) return;
    const sel = data.inspectedId || null;
    delete data.inspectedId; delete data.activePlayerId;
    _undoNow = { json: JSON.stringify(data), sel };
  } catch (e) { /* nothing saved, or storage blocked */ }
}

/* Called after every render: one drag or burst of clicks is one step. */
function _undoWatch() {
  clearTimeout(_undoTimer);
  _undoTimer = setTimeout(_undoNote, 250);
}

function _undoGo(from, to, nothing) {
  _undoNote();   // a change made a moment ago counts
  if (!from.length || !_undoNow) { _showSBAToast(nothing); return; }
  const entry = from.pop();
  const data = JSON.parse(entry.json);
  data.inspectedId = entry.sel;
  if ((data.players || []).some(pl => pl.id === Battlefield.activePlayerId)) data.activePlayerId = Battlefield.activePlayerId;
  const back = _undoNow;
  if (!_restoreFromData(data)) {
    // Put the board back as it was and leave the history alone
    from.push(entry);
    const cur = JSON.parse(back.json); cur.inspectedId = back.sel;
    _restoreFromData(cur);
  } else {
    to.push(back);
  }
  // Restoring renumbers the permanents: read the board again so this state is not taken for a new change.
  try { _undoNow = _undoRead(); } catch (e) { _undoNow = entry; }
  _renderUndoButtons();
  renderAll();
}
function undoBoard() { _undoGo(_undoPast, _undoFuture, 'Nothing to undo.'); }
function redoBoard() { _undoGo(_undoFuture, _undoPast, 'Nothing to redo.'); }

function _renderUndoButtons() {
  const u = document.getElementById('undo-btn'), r = document.getElementById('redo-btn');
  if (u) u.disabled = !_undoPast.length;
  if (r) r.disabled = !_undoFuture.length;
}

/* ─── Board persistence ─── */
const AUTOSAVE_KEY = 'layerInspector.board.v1';
let _autosaveTimer = null;
let _restoreInProgress = false;
let _urlRestoreInFlight = false;  // true while a shared-link board is being re-fetched

/* True when the board has anything worth persisting. */
function _boardHasContent(data) {
  return data.perms.length > 0 || data.players.length > 1 || data.exile.length > 0 ||
    data.players.some(p => p.graveyard?.length || p.libraryTop || p.commanders?.length || p.emblems?.length);
}

/* Debounced autosave to localStorage on every board mutation (via renderAll). */
function _autosaveBoard() {
  if (_restoreInProgress || _urlRestoreInFlight) return;
  clearTimeout(_autosaveTimer);
  _autosaveTimer = setTimeout(_saveBoardNow, 600);
}
function _saveBoardNow() {
  clearTimeout(_autosaveTimer); _autosaveTimer = null;
  try {
    const data = Battlefield.serialize();
    if (_boardHasContent(data)) localStorage.setItem(AUTOSAVE_KEY, JSON.stringify(data));
    else localStorage.removeItem(AUTOSAVE_KEY);
  } catch (e) { /* quota / serialization error — ignore */ }
}
/* A change still waiting to be saved is saved before the page goes (a phone locked, another app opened, the tab closed). */
function _saveBeforeLeaving() { if (_autosaveTimer && !_restoreInProgress && !_urlRestoreInFlight) _saveBoardNow(); }
window.addEventListener('pagehide', _saveBeforeLeaving);
document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'hidden') _saveBeforeLeaving(); });

/* Auto-restore the autosaved board on page load, if present. */
function _autoRestoreBoard() {
  let data;
  try {
    const raw = localStorage.getItem(AUTOSAVE_KEY);
    if (!raw) return false;
    data = JSON.parse(raw);
  } catch (e) { return false; }
  return _restoreFromData(data);
}

/* First-visit fallback (no shared-link board, no autosave): load the bundled Default Board scenario so a
   new player lands on a populated board. Fetched async, so it renders again when done, with the
   URL-restore path's in-flight guard and processing bar. A failure is silent: an empty board. */
const DEFAULT_BOARD_FILE = 'Default Board.json';
function _loadDefaultBoard() {
  _urlRestoreInFlight = true;  // suppress autosave until the async restore settles
  _showProcessingBar();
  fetch('assets/Scenarios/' + encodeURIComponent(DEFAULT_BOARD_FILE), { cache: 'no-store' })
    .then(res => { if (!res.ok) throw new Error('HTTP ' + res.status); return res.json(); })
    .then(data => { _restoreFromData(data); })
    .catch(e => { console.error('Default board load failed:', e); })
    .finally(() => { _urlRestoreInFlight = false; _hideProcessingBar(); renderAll(); });
}

/* Shared restore wrapper — guards autosave re-entry and reports failure. */
function _restoreFromData(data) {
  _restoreInProgress = true;
  let ok = false;
  try { ok = Battlefield.restore(data); }
  catch (e) { console.error('Board restore failed:', e); ok = false; }
  _restoreInProgress = false;
  return ok;
}

/* A board from a file or a link in place of the one that is there (an Undo away). One that can't be read leaves the board as it was: false. */
function _openBoardData(data) {
  _keepBoardForUndo();
  const back = _undoNow;
  if (data && Array.isArray(data.perms) && _restoreFromData(data)) return true;
  if (back) {
    const cur = JSON.parse(back.json);
    cur.inspectedId = back.sel;
    _restoreFromData(cur);
    try { _undoNow = _undoRead(); } catch (e) { /* as it was */ }   // (restoring renumbers the permanents: no change)
  }
  return false;
}

/* Download the current board as a JSON file. */
function exportBoard() {
  const data = Battlefield.serialize();
  if (!_boardHasContent(data)) { _showSBAToast('The board is empty, so there is nothing to export.'); return; }
  const blob = new Blob([JSON.stringify(data, null, 2)], { type: 'application/json' });
  const url = URL.createObjectURL(blob);
  const a = document.createElement('a');
  a.href = url;
  a.download = 'layer-inspector-board.json';
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 60000);   // (Safari on a phone fetches it after the press)
}

/* Pick a JSON file and restore the board from it. */
function importBoard() {
  const input = document.createElement('input');
  input.type = 'file';
  input.accept = 'application/json,.json';
  input.hidden = true;
  document.body.appendChild(input);   // (Safari may drop one that is not in the page while the picker is open)
  input.oncancel = () => input.remove();
  input.onchange = () => {
    input.remove();
    const file = input.files?.[0];
    if (!file) return;
    const reader = new FileReader();
    reader.onload = () => {
      let data;
      try { data = JSON.parse(reader.result); }
      catch (e) {
        _showSBAToast('This file could not be read as a board, so the board stays as it was.');
        return;
      }
      const opened = _openBoardData(data);
      if (opened) _zoneView = 'battlefield';
      renderAll();
      if (!opened) _showSBAToast('This file could not be read as a board, so the board stays as it was.');
    };
    reader.readAsText(file);
  };
  input.click();
}

/* ─── Share board as a link ───
   The board is encoded into the URL hash under `#board=<payload>`, URL-safe base64 of a JSON "lite recipe".
   Unlike file export (each card's full ~5KB Scryfall object), the link stores only each card's NAME plus
   the user's mutable state (counters, targets, tapped, chosen values, timestamps, ...): boardForLink,
   cards-share.js. On open the cards are re-fetched by name from Scryfall, as when adding a card
   (boardFromLink). A card's rules data is identical across printings, so the rebuilt board evaluates
   identically, with a URL short enough to share. */

/* Conservative max share-URL length: ~2000 chars survives every browser and the chat and email programs
   people paste links into, which truncate longer URLs. A truncated #board= payload rebuilds a corrupt
   board, so no link is made past this ceiling. */
const MAX_SHARE_URL_LEN = 2000;
const BOARD_HASH_KEY = 'board';

/* Base64 ↔ URL-safe base64 (no padding). */
function _toB64url(b64) { return b64.replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, ''); }
function _fromB64url(str) {
  let b64 = str.replace(/-/g, '+').replace(/_/g, '/');
  while (b64.length % 4) b64 += '=';
  return b64;
}

/* Uint8Array → URL-safe base64 (btoa is Latin-1, so feed it a binary string). */
function _bytesToB64url(bytes) {
  let s = '';
  for (let i = 0; i < bytes.length; i++) s += String.fromCharCode(bytes[i]);
  return _toB64url(btoa(s));
}

/* URL-safe base64 → Uint8Array. */
function _b64urlToBytes(str) {
  const bin = atob(_fromB64url(str));
  const bytes = new Uint8Array(bin.length);
  for (let i = 0; i < bin.length; i++) bytes[i] = bin.charCodeAt(i);
  return bytes;
}

/* Pipe bytes through a CompressionStream / DecompressionStream and collect the result. */
async function _streamBytes(bytes, stream) {
  const piped = new Blob([bytes]).stream().pipeThrough(stream);
  return new Uint8Array(await new Response(piped).arrayBuffer());
}

/* JSON → URL-safe payload. Preferred: deflate-raw compress → base64url, marked with a leading '~' (not in
   the base64url alphabet) so decode knows the scheme; repeated keys/ids shrink the link several-fold.
   Fallback when CompressionStream is missing or fails: the legacy encodeURIComponent→btoa base64url with no
   '~' prefix (encodeURIComponent first so accented card names survive btoa's Latin-1). */
async function _encodeBoardToPayload(data) {
  const json = JSON.stringify(data);
  if (typeof CompressionStream !== 'undefined') {
    try {
      const input = new TextEncoder().encode(json);
      const packed = await _streamBytes(input, new CompressionStream('deflate-raw'));
      return '~' + _bytesToB64url(packed);
    } catch (e) { /* fall through to plain base64 */ }
  }
  return _toB64url(btoa(encodeURIComponent(json)));
}

/* Inverse of _encodeBoardToPayload: '~' marks deflate-raw, anything else is legacy plain base64.
   Throws on malformed input (caller catches). */
async function _decodeBoardFromPayload(payload) {
  if (payload[0] === '~') {
    const bytes = _b64urlToBytes(payload.slice(1));
    const out = await _streamBytes(bytes, new DecompressionStream('deflate-raw'));
    return JSON.parse(new TextDecoder().decode(out));
  }
  return JSON.parse(decodeURIComponent(atob(_fromB64url(payload))));
}

/* Pull the board payload out of the current URL hash, or null if none. */
function _getBoardPayloadFromUrl() {
  const hash = window.location.hash || '';
  const m = hash.match(/[#&]board=([^&]+)/);
  return m ? m[1] : null;
}

/* Remove the #board= payload from the address bar so later edits and refreshes persist via autosave. */
function _stripBoardHash() {
  history.replaceState(history.state, document.title, window.location.pathname + window.location.search);
}

/* Open the board of a link in place of the one here, which is an Undo away. Its cards are fetched by name first, and nothing changes until
   they are here: where Scryfall can't be reached, a dialog says how many are missing and tries again. `onLoad`: the page was opened by the
   link, so there is no board behind it yet. */
let _linkNo = 0;
async function openSharedBoard(payload, onLoad) {
  const no = ++_linkNo, found = new Map(), key = (name, isToken) => (isToken ? 'T:' : 'C:') + name;
  if (onLoad) _urlRestoreInFlight = true;   // (the empty page is not saved over the reader's own board)
  const ownBoard = () => {
    if (!onLoad) return;
    _urlRestoreInFlight = false; onLoad = false;
    if (!_autoRestoreBoard()) _loadDefaultBoard(); else _undoNow = _undoRead();
    renderAll();
  };
  const open = (data, missing) => {
    _urlRestoreInFlight = false; onLoad = false;
    if (!_openBoardData(data)) {
      renderAll();
      _showSBAToast('This link is damaged, so its board could not be opened.');
      return;
    }
    for (let i = 0; i < 9 && _visibleOverlays().length; i++) dismissTopmost();
    _zoneView = 'battlefield';
    _zoneSel = null;
    showPhoneView('board');
    if (document.body.classList.contains('landing-active')) hideLandingPage();
    renderAll();
    if (missing.length) _showSBAToast(`Missing from this board: ${missing.join(', ')}.`);
  };
  const attempt = async () => {
    _showProcessingBar();
    try {
      const failed = [], unknown = [], asked = new Set();
      const data = await boardFromLink(await _decodeBoardFromPayload(payload), async (name, isToken, print) => {
        const k = key(name, isToken);
        asked.add(k);
        if (!found.has(k)) {
          try { found.set(k, (isToken && await lookUpToken(name)) || await lookUpCard(name)); }
          catch (e) { failed.push(name); return null; }
        }
        if (!found.get(k)) unknown.push(name);
        return inPrinting(found.get(k), print);
      });
      if (no !== _linkNo) return;   // (another link was opened meanwhile)
      if (!failed.length) { open(data, unknown); return; }
      ownBoard();
      _showLinkFailed(failed, asked.size, attempt, () => open(data, [...unknown, ...failed]));
    } catch (e) {
      console.error('Shared board restore failed:', e);
      if (no !== _linkNo) return;
      ownBoard();
      _showSBAToast('This link is damaged, so its board could not be opened.');
    } finally { _hideProcessingBar(); }
  };
  await attempt();
}

/* Some cards of a shared board could not be fetched. */
function _showLinkFailed(failed, total, again, openWithout) {
  const some = failed.length < total, names = failed.length <= 6 ? `: ${failed.join(', ')}` : '';
  const { modal, close } = _openDialog('link-failed-overlay', 'modal confirm-modal', `
    <div class="modal-header">
      <h3>The shared board is not open yet</h3>
      <button class="modal-close" aria-label="Close">${uiIcon('close')}</button>
    </div>
    <div class="modal-body">
      <p>Scryfall could not be reached, so ${some ? `${failed.length} of its ${total} cards could not be fetched${escapeHtml(names)}.` : `its ${total === 1 ? 'card' : total + ' cards'} could not be fetched.`}</p>
      <p>Your own board is unchanged.</p>
    </div>
    <div class="modal-footer">
      ${some ? '<button class="btn btn-ghost btn-sm" data-do="without">Open without them</button>' : ''}
      <button class="btn btn-primary btn-sm" data-do="again">Try again</button>
    </div>`);
  modal.querySelector('.modal-footer').addEventListener('click', (e) => {
    const what = e.target.closest('button')?.dataset.do;
    if (!what) return;
    close();
    if (what === 'again') again(); else openWithout();
  });
}

/* The board of a page opened by a link, else the saved one, else (first visit) the bundled Default Board. */
function _restoreFromUrlOrAutosave() {
  const payload = _getBoardPayloadFromUrl();
  if (!payload) {
    if (!_autoRestoreBoard()) _loadDefaultBoard();
    return;
  }
  // Strip the hash at once so a slow or failed decode/fetch can't leave a re-shareable URL.
  _stripBoardHash();
  openSharedBoard(payload, true);
}

/* A link pasted into the address bar while the site is open: only the hash changes. */
window.addEventListener('hashchange', () => {
  const payload = _getBoardPayloadFromUrl();
  if (!payload) return;
  _stripBoardHash();
  openSharedBoard(payload);
});

/* Copy text to the clipboard, resolving true/false (async Clipboard API, else execCommand). */
function _copyToClipboard(text) {
  if (navigator.clipboard?.writeText) {
    return navigator.clipboard.writeText(text).then(() => true).catch(() => false);
  }
  try {
    const ta = document.createElement('textarea');
    ta.value = text;
    ta.style.position = 'fixed';
    ta.style.opacity = '0';
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand('copy');
    ta.remove();
    return Promise.resolve(ok);
  } catch (e) {
    return Promise.resolve(false);
  }
}

/* Build a shareable URL for the current board and copy it. Refuses (with guidance) when the board is
   empty or the link would be too long. */
async function shareBoard() {
  const data = Battlefield.serialize();
  if (!_boardHasContent(data)) { _showSBAToast('The board is empty, so there is nothing to share.'); return; }

  const payload = await _encodeBoardToPayload(boardForLink(data));
  const url = window.location.origin + window.location.pathname + '#' + BOARD_HASH_KEY + '=' + payload;

  if (url.length > MAX_SHARE_URL_LEN) { _showShareTooLargeDialog(); return; }

  // On a phone, the phone's own share sheet
  if (isPhoneLayout() && navigator.share) {
    try { await navigator.share({ title: 'MTG Layer Inspector', url }); return; }
    catch (e) { if (e.name === 'AbortError') return; }   // (closed without sharing; anything else: copy it)
  }

  _copyToClipboard(url).then(ok => {
    if (ok) _showSBAToast('Link copied. It holds each card by name, so hand-made tokens may be missing: "Save to a file" keeps an exact copy.', 'success');
    else _showShareLinkFallback(url);
  });
}

/* Shown when the encoded board exceeds MAX_SHARE_URL_LEN: why no link was made and how to share anyway. */
function _showShareTooLargeDialog() {
  const { modal, close } = _openDialog('share-too-large-overlay', 'modal confirm-modal', `
    <div class="modal-header">
      <h3>Board too large to share as a link</h3>
      <button class="modal-close" aria-label="Close">${uiIcon('close')}</button>
    </div>
    <div class="modal-body">
      <p>This board is too big to fit in a shareable link. Links have a practical
         length limit (about ${MAX_SHARE_URL_LEN} characters), and longer ones get
         truncated or broken by many chat and email programs — which would rebuild a
         corrupt board when opened. So no link was created.</p>
      <p>To share it anyway, try one of these:</p>
      <ul class="share-advice-list">
        <li><strong>Share the file instead.</strong> Use "Save to a file" to
            download a .json with no size limit; the other person opens it with
            "Open a file".</li>
        <li><strong>Make the board smaller.</strong> Remove any permanents that
            aren't needed to demonstrate the interaction you want to share.</li>
        <li><strong>Trim extra zones and players.</strong> Clear the graveyard,
            exile, and emblems, and remove extra players, unless they're part of the
            effect you're showing.</li>
      </ul>
    </div>
    <div class="modal-footer">
      <button class="btn btn-sm" id="share-too-large-ok">Got it</button>
    </div>`);

  const ok = modal.querySelector('#share-too-large-ok');
  ok.addEventListener('click', close);
  ok.focus();
}

/* Shown when the link fits but the clipboard write was blocked: offers the URL for manual copy. */
function _showShareLinkFallback(url) {
  const { modal, close } = _openDialog('share-link-fallback-overlay', 'modal confirm-modal', `
    <div class="modal-header">
      <h3>Copy share link</h3>
      <button class="modal-close" aria-label="Close">${uiIcon('close')}</button>
    </div>
    <div class="modal-body">
      <p>Your browser blocked automatic copying. Select the link below and copy it
         manually:</p>
      <textarea class="share-link-textarea" readonly rows="4"></textarea>
    </div>
    <div class="modal-footer">
      <button class="btn btn-sm" id="share-link-fallback-ok">Close</button>
    </div>`);

  const ta = modal.querySelector('.share-link-textarea');
  ta.value = url;
  modal.querySelector('#share-link-fallback-ok').addEventListener('click', close);
  ta.focus();
  ta.select();
}

/* Player tab bar: a tab opens that player's board; the open one's opens what is known of the player (openPlayerPanel). */
function renderPlayerTabs() {
  const container = document.getElementById('player-tabs');
  if (!container) return;
  drawInto(container, Battlefield.players.map(player => {
    const open = player.id === Battlefield.activePlayerId;
    return `<button class="player-tab${open ? ' active' : ''}" data-player="${escapeAttr(player.id)}" onclick="${open ? 'openPlayerPanel()' : `switchPlayer('${player.id}')`}"${open ? ' title="Life, hand and other game state"' : ''}>
      <span class="player-tab-name">${escapeHtml(player.name)}</span>
      <span class="player-tab-life">${player.gameState.currentLife}</span>${open ? uiIcon('chevron') : ''}
    </button>`;
  }).join('') + `<button class="player-tab player-tab-add" onclick="addPlayerPrompt()" title="Add a player" aria-label="Add a player">${uiIcon('plus')}</button>`);
  _keepTabInView(container, '.active');
}

/* A row of tabs too long for the screen scrolls: the open one is kept in sight. */
function _keepTabInView(row, open) {
  const tab = row.querySelector(open);
  if (!tab) return;
  const r = row.getBoundingClientRect(), t = tab.getBoundingClientRect();
  if (t.left < r.left) row.scrollLeft -= r.left - t.left;
  else if (t.right > r.right) row.scrollLeft += t.right - r.right;
}

function clearBoard() {
  confirmAction('Clear the whole board, every zone and player included?', () => {
    Battlefield.clear();
    Battlefield.exile = [];   // (clear leaves exile alone)
    _zoneSel = null;
    _zoneView = 'battlefield';
    renderAll();
  });
}

function switchPlayer(playerId) {
  Battlefield.setActivePlayer(playerId);
  Battlefield.evaluate();
  renderAll();
}

function addPlayerPrompt() {
  const { modal, close } = _openDialog('add-player-overlay', 'modal confirm-modal', `
    <div class="modal-header">
      <h3>Add a player</h3>
      <button class="modal-close" aria-label="Close">${uiIcon('close')}</button>
    </div>
    <form>
      <div class="modal-body"><input class="add-player-name" type="text" aria-label="Name" maxlength="30" autocomplete="off" enterkeyhint="done" value="Player ${Battlefield.players.length + 1}"></div>
      <div class="modal-footer"><button class="btn btn-primary btn-sm" type="submit">Add</button></div>
    </form>`);
  const input = modal.querySelector('input');
  modal.querySelector('form').addEventListener('submit', (e) => {
    e.preventDefault();
    const name = input.value.trim();
    if (!name) return;
    close();
    Battlefield.addPlayer(name);
    Battlefield.evaluate();
    renderAll();
  });
  if (!isPhoneLayout()) { input.focus(); input.select(); }   // (on a phone the keyboard would cover "Add")
}

function removePlayer(playerId) {
  confirmAction('Remove this player and all their permanents?', () => {
    closePlayerPanel();
    Battlefield.removePlayer(playerId);
    Battlefield.evaluate();
    renderAll();
  });
}

/* Draggable resize handle for left panel width */
function initPanelResize() {
  const handle = document.getElementById('left-resize-handle');
  if (!handle) return;
  const layout = document.querySelector('.app-layout');
  let startX, startWidth;

  handle.addEventListener('mousedown', (e) => {
    e.preventDefault();
    startX = e.clientX;
    startWidth = document.querySelector('.left-panel').getBoundingClientRect().width;
    // The battlefield may get no thinner than the player tabs' single row (else they would run into the
    // Layer Inspector), so the left panel's width is capped.
    const maxLeftWidth = _maxLeftPanelWidth(layout);
    _setupDrag(handle, 'col-resize', (e2) => {
      const newWidth = Math.max(200, Math.min(maxLeftWidth, startWidth + (e2.clientX - startX)));
      layout.style.setProperty('--left-panel-width', newWidth + 'px');
    });
  });
}

/* Largest left-panel width that still leaves the battlefield at least as wide as the player-tabs row,
   measured live so it tracks the player count. The Layer Inspector and the handle are fixed-width. */
function _maxLeftPanelWidth(layout) {
  const layoutWidth = layout.getBoundingClientRect().width;
  const inspector = layout.querySelector('.panel:last-child');
  const inspectorWidth = inspector ? inspector.getBoundingClientRect().width : 380;
  const handle = document.getElementById('left-resize-handle');
  const handleWidth = handle ? handle.getBoundingClientRect().width : 6;
  return Math.max(200, layoutWidth - inspectorWidth - handleWidth - _playerTabsRowWidth());
}

/* Intrinsic single-row width of the player-tabs container (tab widths + gaps + horizontal padding). */
function _playerTabsRowWidth() {
  const tabsEl = document.getElementById('player-tabs');
  if (!tabsEl) return 200;
  const cs = getComputedStyle(tabsEl);
  const padX = parseFloat(cs.paddingLeft || 0) + parseFloat(cs.paddingRight || 0);
  const gap = parseFloat(cs.columnGap || cs.gap || 0) || 0;
  const kids = Array.from(tabsEl.children);
  if (!kids.length) return 200;
  const childrenW = kids.reduce((s, k) => s + k.getBoundingClientRect().width, 0);
  // +4px guards against sub-pixel rounding, so the add "+" tab never wraps at the minimum width.
  return Math.ceil(padX + childrenW + gap * (kids.length - 1)) + 4;
}

/* [END: INIT] */

/* [KEY: SEARCH-UI] */
let _lastSearchQuery = '';
let _searchTokensMode = false;

function bindSearchUI() {
  const input = document.getElementById('card-search-input');
  const results = document.getElementById('search-results');
  const tokenToggle = document.getElementById('search-token-toggle');
  let debounce = null;

  tokenToggle?.addEventListener('change', () => {
    _searchTokensMode = tokenToggle.checked;
    if (_lastSearchQuery.length >= 2) doSearch(_lastSearchQuery);
  });

  input.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(async () => {
      const q = input.value.trim();
      if (q.length < 2) { results.innerHTML = ''; _lastSearchQuery = ''; return; }
      _lastSearchQuery = q;
      doSearch(q);
    }, 250);
  });
  _bindSearchClear(input, closeSearch);

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(debounce);
      const q = input.value.trim();
      if (!q) return;
      _lastSearchQuery = q;
      doSearch(q);
    }
  });
}

async function doSearch(query) {
  const results = document.getElementById('search-results');
  _searchBusy(results);
  const place = searchPlace();
  const cards = await searchScryfall(place.query ? place.query(query) : query, { searchTokens: _searchTokensMode && !place.add });
  if (query !== _lastSearchQuery) return;   // (typed on, or another zone opened, meanwhile)
  renderSearchResults(cards);
}

function renderSearchResults(cards) {
  const results = document.getElementById('search-results');
  if (!cards.length) {
    _searchEmpty(results, () => doSearch(_lastSearchQuery));
    results.classList.remove('search-busy');
    return;
  }

  let html = `<div class="search-results-header"><span class="search-count">${cards.length} result${cards.length !== 1 ? 's' : ''}</span><button class="search-close-btn" onclick="closeSearch()" title="Close search results">Close</button></div>`;
  html += cards.map((card, i) => _searchResultCardHtml(card, i, searchPlace().text)).join('');

  if (hasMoreScryfallResults()) html += `<button class="btn-load-more" id="load-more-btn">Load more results…</button>`;

  results.innerHTML = html;

  _bindSearchRows(results, cards, addCardFromSearch);

  const loadMoreBtn = document.getElementById('load-more-btn');
  loadMoreBtn?.addEventListener('click', async () => {
    loadMoreBtn.textContent = 'Loading…';
    loadMoreBtn.disabled = true;
    renderSearchResults(await searchScryfall(_lastSearchQuery, { loadMore: true, searchTokens: _searchTokensMode }));
  });
}

/* A card with two faces to choose between (not a Room, whose faces are both kept). */
function _needsFaceChoice(card) {
  const isRoom = card.card_faces?.some(f => (f.type_line || '').includes('Room'));
  return !isRoom && card.card_faces?.length >= 2 && (_hasChooseableFaces(card) || card.layout === 'modal_dfc');
}

/* `done`, when given, is called with the permanent or spell once it is there (a card with two faces asks first). */
function addCardToBattlefield(card, done) {
  // A dungeon is never on the battlefield (CR 309.2), nor a plane, vanguard, scheme or conspiracy: it goes to the command zone, which is then shown.
  if (_dungeonFace(card) || _commandCardKind(card)) {
    const dungeon = Battlefield.addPermanent(card);
    closeSearch();
    if (done) done(dungeon);
    showZone('command');
    _zoneCommit();
    noteNewCard(dungeon.id);
    return;
  }
  if (_needsFaceChoice(card)) _showSplitFaceModal(card, done);
  else _doAddCardToBattlefield(card, {}, done);
}

function _doAddCardToBattlefield(card, opts, done) {
  const resolvedFace = (opts.faceIndex !== undefined && card.card_faces)
    ? card.card_faces[opts.faceIndex]
    : card;
  const typeLine = (resolvedFace.type_line || card.type_line || '').toLowerCase();
  if (/\b(instant|sorcery)\b/.test(typeLine)) {
    const spell = Battlefield.addSpell(card, {
      ...opts,
      controller: Battlefield.activePlayerId,
      owner: Battlefield.activePlayerId,
    });
    closeSearch();
    Battlefield.inspectedId = spell.id;
    if (done) done(spell);
    Battlefield.evaluate();
    renderAll();
    noteNewCard(spell.id);
    askChoices(spell.id, true);
    return;
  }

  const perm = Battlefield.addPermanent(card, { isToken: _isTokenCard(card), ...opts });
  closeSearch();
  if (done) done(perm);
  Battlefield.evaluate();
  renderAll();
  noteNewCard(perm.id);
  // (On a phone the strip over the board is about one card: a new one, where none is chosen.)
  const none = isPhoneLayout() && !Battlefield.inspectedId && !zoneSelection();
  if (none || Battlefield.permanents.filter(p => !p.isManualEffect).length === 1) {
    selectPermanent(perm.id);
  }
  if ((perm.printedSubtypes || []).includes('Aura')) askChoices(perm.id);
}

let _pendingSplitCard = null, _pendingSplitDone = null;

function _showSplitFaceModal(card, done) {
  _pendingSplitCard = card;
  _pendingSplitDone = done || null;
  const faces = card.card_faces;
  const faceCards = faces.map((face, i) => `
    <div class="split-face-option" onclick="_confirmSplitFace(${i})">
      <div class="split-face-header">
        <span class="split-face-name">${escapeHtml(face.name || '')}</span>
        <span class="split-face-cost">${escapeHtml(face.mana_cost || '')}</span>
      </div>
      <div class="split-face-type">${escapeHtml(face.type_line || '')}</div>
      ${face.oracle_text ? `<div class="split-face-oracle">${escapeHtml(face.oracle_text).replace(/\n/g, '<br>')}</div>` : ''}
    </div>`).join('<div class="split-face-divider">//</div>');

  const html = `<div class="modal-overlay" id="split-face-modal" onclick="if(event.target===this)_closeSplitFaceModal()">
    <div class="modal split-face-modal-box">
      <div class="modal-header">
        <h3>${card.layout === 'double_faced_token' ? 'Choose which token to add' : 'Choose which half to play'} — <em>${escapeHtml(card.name)}</em></h3>
        <button class="modal-close" aria-label="Close" onclick="_closeSplitFaceModal()">${uiIcon('close')}</button>
      </div>
      <div class="modal-body split-face-body">${faceCards}</div>
    </div>
  </div>`;
  document.body.insertAdjacentHTML('beforeend', html);
}

function _confirmSplitFace(faceIndex) {
  const card = _pendingSplitCard, done = _pendingSplitDone;
  _closeSplitFaceModal();
  if (!card) return;
  _doAddCardToBattlefield(card, { faceIndex }, done);
}

function _closeSplitFaceModal() {
  _removeEl('split-face-modal');
  _pendingSplitCard = _pendingSplitDone = null;
}

function switchSplitFace(id) {
  Battlefield.switchSplitFace(id);
  Battlefield.evaluate();
  renderAll();
}

function toggleRoomLock(id, faceIndex) {
  Battlefield.toggleRoomLock(id, faceIndex);
  Battlefield.evaluate();
  renderAll();
}

/* [KEY: DUAL-OPTIONS-POPUP]  —  Popup for Room / split cards */
let _dualOptionsPermId = null;
let _dualOptionsTempFace = null; // for split cards: temp selected face index

function openDualOptionsPopup(permId) {
  _dualOptionsPermId = permId;
  const perm = Battlefield.getPermById(permId);
  if (!perm) return;
  if (perm.isChooseableFace) _dualOptionsTempFace = perm.activeFaceIndex ?? 0;

  let overlay = document.getElementById('dual-options-overlay');
  if (!overlay) {
    overlay = _createModalOverlay('dual-options-overlay', closeDualOptionsPopup);
    document.body.appendChild(overlay);
  }
  overlay.onclick = (e) => { if (e.target === overlay) closeDualOptionsPopup(); };
  overlay.style.display = 'flex';
  _renderDualOptionsContent();
}

function _renderDualOptionsContent() {
  const perm = Battlefield.getPermById(_dualOptionsPermId);
  if (!perm) return;
  const overlay = document.getElementById('dual-options-overlay');
  if (!overlay) return;

  const room = Battlefield.roomOf(_dualOptionsPermId);

  let optionsHtml = '';
  let footerHtml = '';

  if (room) {
    optionsHtml = room.faces.map((rf, i) => {
      const locked = room.locked[i];
      return `<div class="dual-opt-entry ${locked ? '' : 'dual-opt-active'}">
        <div class="dual-opt-header">
          <span class="dual-opt-name">${escapeHtml(rf.name)}</span>
          <span class="dual-opt-cost">${escapeHtml(rf.mana_cost)}</span>
          <button class="dual-opt-toggle-btn ${locked ? 'dual-opt-locked' : 'dual-opt-unlocked'}"
            onclick="_dualOptionsRoomToggle(${i})">
            ${locked ? 'Locked' : 'Unlocked'}
          </button>
        </div>
        ${rf.oracle_text ? `<div class="dual-opt-oracle">${escapeHtml(rf.oracle_text).replace(/\n/g, '<br>')}</div>` : ''}
      </div>`;
    }).join('');
    // Rooms apply changes at once, so the footer only closes
    footerHtml = `<div class="modal-footer">
      <button class="modal-popup-cancel-btn" onclick="closeDualOptionsPopup()">Done</button>
    </div>`;
  } else if (perm.isChooseableFace && perm.scryfallData?.card_faces) {
    const faces = perm.scryfallData.card_faces;
    optionsHtml = faces.map((f, i) => {
      const isSelected = _dualOptionsTempFace === i;
      const oracleRaw = f.oracle_text || '';
      const typeLine = f.type_line || '';
      return `<div class="dual-opt-entry ${isSelected ? 'dual-opt-active' : ''}" onclick="_dualOptionsFaceSelect(${i})">
        <div class="dual-opt-header">
          <label class="dual-opt-radio-label">
            <input type="radio" name="dual_opt_face" ${isSelected ? 'checked' : ''}
              onchange="_dualOptionsFaceSelect(${i})">
            <span class="dual-opt-name">${escapeHtml(f.name || '')}</span>
          </label>
          <span class="dual-opt-cost">${escapeHtml(f.mana_cost || '')}</span>
        </div>
        ${typeLine ? `<div class="dual-opt-type">${escapeHtml(typeLine)}</div>` : ''}
        ${oracleRaw ? `<div class="dual-opt-oracle">${escapeHtml(oracleRaw).replace(/\n/g, '<br>')}</div>` : ''}
      </div>`;
    }).join('');
    footerHtml = `<div class="modal-footer">
      <button class="modal-popup-apply-btn" onclick="applyDualOptionsPopup()">Apply</button>
      <button class="modal-popup-cancel-btn" onclick="closeDualOptionsPopup()">Cancel</button>
    </div>`;
  }

  const title = room ? `${room.faces.map(f => f.name).join(' // ')} — Rooms` : `${perm.scryfallData?.name || perm.name} — Choose Half`;
  overlay.innerHTML = `
    <div class="modal modal-dual-options">
      <div class="modal-header">
        <h3>${escapeHtml(title)}</h3>
        <button class="modal-close" aria-label="Close" onclick="closeDualOptionsPopup()">${uiIcon('close')}</button>
      </div>
      <div class="modal-body">
        <div class="dual-opt-list">${optionsHtml}</div>
      </div>
      ${footerHtml}
    </div>`;
}

function _dualOptionsRoomToggle(faceIndex) {
  if (!_dualOptionsPermId) return;
  Battlefield.toggleRoomLock(_dualOptionsPermId, faceIndex);
  Battlefield.evaluate();
  renderAll();
  _renderDualOptionsContent();
}

function _dualOptionsFaceSelect(faceIndex) {
  _dualOptionsTempFace = faceIndex;
  _renderDualOptionsContent();
}

function applyDualOptionsPopup() {
  if (!_dualOptionsPermId) return;
  const perm = Battlefield.getPermById(_dualOptionsPermId);
  if (!perm || !perm.isChooseableFace) { closeDualOptionsPopup(); return; }
  if (_dualOptionsTempFace !== null && _dualOptionsTempFace !== perm.activeFaceIndex) {
    Battlefield.switchSplitFace(_dualOptionsPermId, _dualOptionsTempFace);
    Battlefield.evaluate();
    renderAll();
  }
  closeDualOptionsPopup();
}

function closeDualOptionsPopup() {
  _dualOptionsPermId = null;
  _dualOptionsTempFace = null;
  const overlay = document.getElementById('dual-options-overlay');
  if (overlay) overlay.style.display = 'none';
}

function closeSearch() {
  document.getElementById('card-search-input').value = '';
  document.getElementById('search-results').innerHTML = '';
  _lastSearchQuery = '';
}

/* [END: SEARCH-UI] */
