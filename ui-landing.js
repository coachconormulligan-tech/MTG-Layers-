/* ui-landing.js — Dedicated landing page.

   The front door: a big card search where the player stages cards in timestamp order, right under the box, then
   presses "Examine" to enter the sandbox with those cards added. Only what can be done now is offered: "Examine" once
   a card is staged, "Continue saved board" while there is one, else the bundled Default Board, and until the first card a
   few examples. "New board" in Options comes back here (startNewBoard).

   Visibility is driven by `body.landing-active` (see styles.css), as `body.utility-page-open` is. The
   sandbox DOM stays in place underneath and is only rendered once we leave the landing page. */

/* [KEY: LANDING] */
let _landingStaged = [];        // [{ uid, card }] in timestamp order (earliest first)
let _landingStageSeq = 0;       // monotonic id source for stable drag identity
let _landingLastResults = [];   // last Scryfall result set (indexed by the result rows)
let _landingSearchTokens = false;
let _landingLastQuery = '';

function bindLandingUI() {
  const input = document.getElementById('landing-search-input');
  const tokenToggle = document.getElementById('landing-token-toggle');
  if (!input) return;
  let debounce = null;

  tokenToggle?.addEventListener('change', () => {
    _landingSearchTokens = tokenToggle.checked;
    if (_landingLastQuery.length >= 2) _doLandingSearch(_landingLastQuery);
  });

  // Once someone is searching the title makes room: on a phone the keyboard takes half the screen.
  input.addEventListener('focus', () => document.body.classList.add('landing-busy'));
  _bindSearchClear(input, () => {
    input.value = '';
    _landingLastQuery = '';
    document.getElementById('landing-search-results').innerHTML = '';
  });

  input.addEventListener('input', () => {
    clearTimeout(debounce);
    debounce = setTimeout(() => {
      const q = input.value.trim();
      const results = document.getElementById('landing-search-results');
      if (q.length < 2) { if (results) results.innerHTML = ''; _landingLastQuery = ''; return; }
      _landingLastQuery = q;
      _doLandingSearch(q);
    }, 250);
  });

  input.addEventListener('keydown', (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      clearTimeout(debounce);
      const q = input.value.trim();
      if (!q) return;
      _landingLastQuery = q;
      _doLandingSearch(q);
    }
  });
}

/* The board as it stands in this tab, or the one saved in this browser. */
function _boardToContinue() {
  if (_boardHasContent(Battlefield.serialize())) return true;
  try { return !!localStorage.getItem(AUTOSAVE_KEY); } catch (e) { return false; }
}

function showLandingPage() {
  document.body.classList.add('landing-active');
  document.body.classList.remove('landing-busy');
  _renderLandingExamples();
  renderLandingStage();
  window.scrollTo(0, 0);
  notePlace();
  const input = document.getElementById('landing-search-input');
  if (input && !isPhoneLayout()) setTimeout(() => input.focus(), 50);   // (on a phone the keyboard would cover the page)
}

function hideLandingPage() {
  document.body.classList.remove('landing-active');
  document.getElementById('landing-search-input').blur();
  notePlace();
}

/* "New board" in Options: the start page again. The board there now is untouched until "Examine", and an Undo away after. */
function startNewBoard() {
  _landingStaged = [];
  showPhoneView('board');
  showLandingPage();
}

async function _doLandingSearch(query) {
  const results = document.getElementById('landing-search-results');
  if (!results) return;
  _searchBusy(results);
  const cards = await searchScryfall(query, { searchTokens: _landingSearchTokens });
  // Guard against an out-of-order response after the query changed.
  if (query !== _landingLastQuery) return;
  _landingLastResults = cards;
  _renderLandingSearchResults(cards);
}

function _renderLandingSearchResults(cards) {
  const results = document.getElementById('landing-search-results');
  if (!results) return;
  if (!cards.length) {
    _searchEmpty(results, () => _doLandingSearch(_landingLastQuery));
    results.classList.remove('search-busy');
    return;
  }

  let html = `<div class="search-results-header"><span class="search-count">${cards.length} result${cards.length !== 1 ? 's' : ''}</span></div>`;
  html += cards.map((card, i) => _searchResultCardHtml(card, i, 'Add to the examination list')).join('');

  if (hasMoreScryfallResults()) html += `<button class="btn-load-more" id="landing-load-more-btn">Load more results…</button>`;

  results.innerHTML = html;

  _bindSearchRows(results, cards, _landingAddStaged);

  const loadMoreBtn = document.getElementById('landing-load-more-btn');
  loadMoreBtn?.addEventListener('click', async () => {
    loadMoreBtn.textContent = 'Loading…';
    loadMoreBtn.disabled = true;
    const moreCards = await searchScryfall(_landingLastQuery, { loadMore: true, searchTokens: _landingSearchTokens });
    _landingLastResults = moreCards;
    _renderLandingSearchResults(moreCards);
  });
}

function _landingAddStaged(card) {
  if (!card) return;
  _landingStaged.push({ uid: 'ls_' + (++_landingStageSeq), card });
  renderLandingStage();
  const input = document.getElementById('landing-search-input');
  if (input) { input.value = ''; input.focus(); }   // (ready for the next card)
  const results = document.getElementById('landing-search-results');
  if (results) results.innerHTML = '';
  _landingLastQuery = '';
}

function removeLandingStaged(uid) {
  _landingStaged = _landingStaged.filter(entry => entry.uid !== uid);
  renderLandingStage();
}

function renderLandingStage() {
  const list = document.getElementById('landing-stage-list');
  const wrap = document.getElementById('landing-stage');
  const btn = document.getElementById('landing-examine-btn');
  const cont = document.getElementById('landing-continue-btn');
  if (!list) return;

  const staged = _landingStaged.length, saved = _boardToContinue();
  btn.hidden = !staged;
  cont.hidden = !!staged && !saved;
  cont.textContent = saved ? 'Continue saved board' : 'Open an example board';
  document.getElementById('landing-start').hidden = !!staged;
  document.querySelector('.landing-stage-hint').hidden = staged < 2;

  if (!staged) {
    list.innerHTML = '';
    if (wrap) wrap.hidden = true;
    return;
  }

  if (wrap) wrap.hidden = false;
  list.innerHTML = _landingStaged.map((entry, i) => {
    const card = entry.card;
    const imgUri = _smallImageUri(card);
    return `
    <div class="landing-stage-item" draggable="true" data-uid="${entry.uid}">
      <span class="landing-stage-handle" title="Drag to reorder">${uiIcon('grip')}</span>
      <span class="landing-stage-number">${i + 1}.</span>
      ${imgUri ? `<img class="landing-stage-thumb" src="${imgUri}" alt="" onerror="this.style.display='none'">` : ''}
      <div class="landing-stage-info">
        <div class="landing-stage-name">${escapeHtml(card.name)}</div>
        <div class="landing-stage-type">${escapeHtml(card.type_line || '')}</div>
      </div>
      <button class="landing-stage-remove" title="Remove" aria-label="Remove ${escapeAttr(card.name)}" onclick="removeLandingStaged('${entry.uid}')">${uiIcon('close')}</button>
    </div>`;
  }).join('');

  if (btn) btn.textContent = `Examine (${_landingStaged.length})`;
  _initLandingStageDrag(list);
}

/* HTML5 drag reorder, as initDragDrop() in ui-timestamp.js, but of the local _landingStaged array. */
function _initLandingStageDrag(container) {
  let draggedEl = null;
  const commitOrder = () => {
    const order = [...container.querySelectorAll('.landing-stage-item')].map(el => el.dataset.uid);
    _landingStaged.sort((a, b) => order.indexOf(a.uid) - order.indexOf(b.uid));
    renderLandingStage();
  };

  container.querySelectorAll('.landing-stage-item').forEach(item => {
    item.addEventListener('dragstart', (e) => {
      draggedEl = item;
      item.classList.add('ts-dragging');
      e.dataTransfer.effectAllowed = 'move';
    });

    item.addEventListener('dragend', () => {
      item.classList.remove('ts-dragging');
      container.querySelectorAll('.landing-stage-item').forEach(el => el.classList.remove('ts-dragover'));
      commitOrder();
    });

    item.addEventListener('dragover', (e) => {
      e.preventDefault();
      if (item === draggedEl || !draggedEl) return;
      const rect = item.getBoundingClientRect();
      container.insertBefore(draggedEl, e.clientY < rect.top + rect.height / 2 ? item : item.nextSibling);
    });

    item.addEventListener('dragenter', (e) => {
      e.preventDefault();
      if (item !== draggedEl) item.classList.add('ts-dragover');
    });

    item.addEventListener('dragleave', () => item.classList.remove('ts-dragover'));
  });

  bindTouchReorder(container, '.landing-stage-item', '.landing-stage-handle', commitOrder);
}

/* Add one staged card to the battlefield by the sandbox add path. Split / MDFC cards take their first face so
   a batch add never stops on a face-choice modal; faces can be switched in the sandbox. */
function _addStagedCardToBattlefield(card) {
  _doAddCardToBattlefield(card, _needsFaceChoice(card) ? { faceIndex: 0 } : {});
  _newCardKey = null;
  _afterRender.length = 0;   // (nothing is asked over a board that was put together on the start page)
}

/* Interactions people look up, one press from the start page to the board. */
const LANDING_EXAMPLES = [   // (`card`: the one the interaction is about)
  { names: ['Blood Moon', 'Urborg, Tomb of Yawgmoth'], card: 'Urborg, Tomb of Yawgmoth' },
  { names: ['Humility', 'Opalescence'], card: 'Humility' },
  { names: ['Dress Down', 'Magus of the Moon', 'Breeding Pool'], card: 'Breeding Pool' },
];

/* The card a built board is about is the one chosen, on its controller's side and in sight. (Before the board is drawn.) */
function showCardInQuestion(name) {
  const perm = name && Battlefield.permanents.find(p => p.name === name && !p.isManualEffect);
  if (!perm) return;
  Battlefield.setActivePlayer(placeOfCard(perm.id).playerId);
  selectInspected(perm.id);
  noteNewCard(perm.id);
}

function _renderLandingExamples() {
  document.getElementById('landing-examples').innerHTML = LANDING_EXAMPLES.map(({ names }, i) =>
    `<button class="landing-example" onclick="openLandingExample(${i}, this)"><span>${escapeHtml(names.slice(0, -1).join(', ') + ' and ' + names[names.length - 1])}</span>${uiIcon('chevron')}</button>`).join('');
}

async function openLandingExample(i, btn) {
  const text = btn.querySelector('span'), { names, card } = LANDING_EXAMPLES[i];
  btn.disabled = true;
  const cards = await Promise.all(names.map(fetchCardByName));
  btn.disabled = false;
  if (!document.body.classList.contains('landing-active') || _landingStaged.length) return;   // (gone on meanwhile)
  if (cards.some(c => !c)) { text.textContent = 'Could not reach Scryfall. Try again.'; return; }
  _landingStaged = cards.map(card => ({ uid: 'ls_' + (++_landingStageSeq), card }));
  examineFinalState();
  showCardInQuestion(card);
}

/* The landing-page call to action. Leaves the landing page and enters the sandbox:
   - With staged cards (and not an explicit "Continue"): replace the board with exactly
     those cards, in the staged timestamp order (Undo brings back the board before).
   - Otherwise: the board as it stands in this tab, or restore the saved board, or the bundled Default Board for a first visit. */
function examineFinalState(forceContinue) {
  const staged = _landingStaged.slice();
  showPhoneView('board');
  hideLandingPage();
  window.scrollTo(0, 0);

  if (!forceContinue && staged.length) {
    _keepBoardForUndo();
    _zoneView = 'battlefield';
    _zoneSel = null;
    Battlefield.clear();
    Battlefield.exile = [];   // (clear leaves exile alone)
    for (const entry of staged) _addStagedCardToBattlefield(entry.card);
    Battlefield.evaluate();
    renderAll();
    _landingStaged = [];
  } else if (_boardHasContent(Battlefield.serialize())) {
    renderAll();
  } else {
    _zoneView = 'battlefield';
    // No staged cards (or "Continue"): no #board= here, so autosave-else-default. Both paths render on
    // their own, but renderAll() covers the synchronous autosave restore.
    _restoreFromUrlOrAutosave();
    renderAll();
  }

  maybeShowFirstHint();
}

/* Back from the start page to the board, without the buttons (ui-nav.js). */
function openBoardFromStart() { examineFinalState(true); }
/* [END: LANDING] */
