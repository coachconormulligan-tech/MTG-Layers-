/* [KEY: COMMANDER-UI] */
let _commanderSearchOpen = false;

function renderCommanderPanel() {
  const panel = document.getElementById('commander-panel');
  if (!panel) return;

  let html = '';

  // Show current commanders
  if (Battlefield.commanders.length > 0) {
    html += '<div class="commander-list">';
    Battlefield.commanders.forEach((c, i) => {
      const onBf = c.linkedPermId
        ? Battlefield.permanents.some(p => p.id === c.linkedPermId)
        : Battlefield.permanents.some(p => !p.isManualEffect && p.name === c.name);
      // Eminence abilities of a commander in the command zone (on the battlefield they are ordinary parsed abilities)
      let eminenceHtml = '';
      if (!onBf) {
        const face = c.card.card_faces ? c.card.card_faces[0] : c.card;
        const oracleText = face.oracle_text || c.card.oracle_text || '';
        const sourceId = 'cmdzone_' + i;
        extractAbilities(oracleText).forEach((text, ai) => {
          if (!/in the command zone or on the battlefield/i.test(text)) return;
          const strippedText = text.replace(/^[^{\n.;"—\u2014]+[\u2014—]\s*/g, '');
          const [t] = Battlefield.extractTriggeredAbilities([strippedText]);
          const [a] = Battlefield.extractActivatedAbilities([strippedText]);
          let inner = '<span class="commander-eminence-static">Static</span>';
          if (t || a) {
            const count = t ? Battlefield.getTriggerCount(sourceId, ai) : Battlefield.getActivateCount(sourceId, ai);
            const limit = t ? t.triggerLimit : a.activateLimit;
            const atLimit = limit !== null && count >= limit;
            inner = `<button class="btn btn-sm btn-commander-trigger${atLimit ? ' disabled' : ''}"
                  onclick="fireCommandZoneAbility(${i}, ${ai}, '${t ? 'trigger' : 'activated'}')"
                  ${atLimit ? 'disabled' : ''}>${t ? 'Trigger' : 'Activate'}</button>`;
          }
          eminenceHtml += `<div class="commander-eminence-row">
                <span class="commander-eminence-badge" data-tooltip="${escapeAttr(text)}">Eminence</span>
                ${inner}
              </div>`;
        });
      }
      html += `<div class="commander-card">
        ${c.imageUri ? `<img src="${c.imageUri}" class="commander-img" alt="${escapeAttr(c.name)}">` : ''}
        <div class="commander-info">
          <span class="commander-name">${escapeHtml(c.name)}</span>
          ${!onBf ? `<button class="btn btn-sm zone-details-btn" onclick="openZoneCardDetails('commander',${i})">Details</button>` : ''}
          <div class="commander-actions">
            ${!onBf ? `<button class="btn btn-sm btn-commander-add" onclick="putCommanderOnBattlefield(${i})" title="Put onto battlefield">Put on battlefield</button>` : '<span class="commander-on-bf">On battlefield</span>'}
            <button class="btn btn-sm btn-commander-remove" onclick="removeCommander(${i})" title="Remove">${uiIcon('close')}</button>
          </div>
          <div class="commander-cast-row">
            <span class="commander-cast-label">Times cast:</span>
            <button class="gs-btn" onclick="modifyCommanderCast(${i}, -1)">−</button>
            <span class="commander-cast-value">${c.castCount || 0}</span>
            <button class="gs-btn" onclick="modifyCommanderCast(${i}, 1)">+</button>
          </div>
          ${eminenceHtml ? `<div class="commander-eminence">${eminenceHtml}</div>` : ''}
        </div>
      </div>`;
    });
    html += '</div>';
  }

  // Set commander button / search
  if (_commanderSearchOpen) {
    html += `<div class="commander-search">
      <input type="text" id="commander-search-input" placeholder="Search commander…" autocomplete="off">
      <div id="commander-search-results"></div>
      <button class="btn btn-sm" onclick="closeCommanderSearch()">Cancel</button>
    </div>`;
  } else {
    html += `<button class="btn btn-sm btn-set-commander" onclick="openCommanderSearch()">+ Set Commander</button>`;
  }

  panel.innerHTML = html;

  if (_commanderSearchOpen) _bindSearchInput('commander-search-input', 300, doCommanderSearch);
}

function openCommanderSearch() {
  _commanderSearchOpen = true;
  // The section defaults to collapsed; expand it so the search box is visible.
  openZonePane('commander');
  renderCommanderPanel();
}

function closeCommanderSearch() { _commanderSearchOpen = false; renderCommanderPanel(); }

async function doCommanderSearch(query) {
  const resultsDiv = document.getElementById('commander-search-results');
  if (!resultsDiv) return;
  if (query.length < 2) { resultsDiv.innerHTML = ''; return; }

  // Search scryfall for any legal commander. is:commander covers legendary creatures, the
  // "can be your commander" cards, and oddities like Grist, the Hunger Tide — a legendary
  // planeswalker that's a creature while not on the battlefield (so it qualifies as a commander).
  const scryfallQuery = `${query} is:commander`;
  try {
    const cards = await searchScryfall(scryfallQuery);
    _commanderSearchResults = cards || [];
    resultsDiv.innerHTML = _commanderSearchResults.slice(0, 10).map((card, i) => {
      const face = card.card_faces ? card.card_faces[0] : card;
      const name = face.name || card.name;
      const imgUri = face.image_uris?.small || card.image_uris?.small || '';
      return `<div class="commander-search-result" onclick="selectCommander(${i})">
        ${imgUri ? `<img src="${imgUri}" class="commander-result-img">` : ''}
        <span>${escapeHtml(name)}</span>
      </div>`;
    }).join('') || '<div class="dim" style="padding:4px;">No results</div>';
  } catch (e) {
    resultsDiv.innerHTML = '<div class="dim" style="padding:4px;">Search error</div>';
  }
}

let _commanderSearchResults = [];

function selectCommander(index) {
  const card = _commanderSearchResults[index];
  if (!card) return;
  Battlefield.addCommander(card);
  _commanderSearchOpen = false;
  renderCommanderPanel();
}

function putCommanderOnBattlefield(index) {
  const perm = Battlefield.putCommanderOnBattlefield(index);
  if (!perm) return;
  document.getElementById('card-search-input').value = '';
  document.getElementById('search-results').innerHTML = '';
  Battlefield.evaluate();
  renderAll();
  if (Battlefield.permanents.filter(p => !p.isManualEffect).length === 1) {
    selectPermanent(perm.id);
  }
}

function removeCommander(index) { Battlefield.removeCommander(index); renderCommanderPanel(); }

function modifyCommanderCast(index, delta) { Battlefield.modifyCommanderCast(index, delta); renderCommanderPanel(); }

/* Fire an eminence ability from a commander in the command zone. */
function fireCommandZoneAbility(commanderIdx, abilityIdx, kind) {
  const commander = Battlefield.commanders[commanderIdx];
  if (!commander) return;
  const face = commander.card.card_faces ? commander.card.card_faces[0] : commander.card;
  const oracleText = face.oracle_text || commander.card.oracle_text || '';
  const abilities = extractAbilities(oracleText);
  const abilityText = abilities[abilityIdx];
  if (!abilityText) return;
  // Strip ability word prefix (e.g. "Eminence — ") so extract functions see "Whenever..."
  const strippedText = abilityText.replace(/^[^{\n.;"—\u2014]+[\u2014—]\s*/g, '');
  const extractFn = kind === 'trigger'
    ? Battlefield.extractTriggeredAbilities
    : Battlefield.extractActivatedAbilities;
  const extracted = extractFn([strippedText]);
  if (extracted.length === 0) return;
  const effectText = extracted[0].effectText;
  const firedAtStates = Battlefield.getAllFinalStates();
  Battlefield.addCommandZoneAbility(commanderIdx, abilityIdx, effectText, abilityText, kind, firedAtStates);
  Battlefield.evaluate();
  renderAll();
}
/* [END: COMMANDER-UI] */

/* [KEY: EMBLEM-UI] */
let _emblemSearchOpen = false;
let _emblemSearchResults = [];

function renderEmblemPanel() {
  const panel = document.getElementById('emblem-panel');
  if (!panel) return;

  let html = '';

  if (Battlefield.emblems.length > 0) {
    html += '<div class="emblem-list">';
    const finalStates = Battlefield.getAllFinalStates();
    Battlefield.emblems.forEach((e, i) => {
      const previewText = e.card.oracle_text || (e.card.card_faces?.[0]?.oracle_text) || '';
      html += `<div class="emblem-card">
        ${e.imageUri ? `<img src="${e.imageUri}" class="emblem-img" alt="${escapeAttr(e.name)}">` : '<div class="emblem-img-placeholder">EMB</div>'}
        <div class="emblem-info">
          <span class="emblem-name">${escapeHtml(e.name)}</span>
          ${_renderEmblemText(e, previewText, finalStates)}
          <div class="emblem-actions">
            <button class="btn btn-sm btn-emblem-remove" onclick="removeEmblemUI(${i})" title="Remove emblem">Remove</button>
          </div>
        </div>
      </div>`;
    });
    html += '</div>';
  }

  if (_emblemSearchOpen) {
    html += `<div class="emblem-search">
      <input type="text" id="emblem-search-input" placeholder="Search emblem by planeswalker name…" autocomplete="off">
      <div id="emblem-search-results"></div>
      <button class="btn btn-sm" onclick="closeEmblemSearch()">Cancel</button>
    </div>`;
  } else {
    html += `<button class="btn btn-sm btn-set-commander" onclick="openEmblemSearch()">+ Add Emblem</button>`;
  }

  panel.innerHTML = html;

  if (_emblemSearchOpen) _bindSearchInput('emblem-search-input', 300, doEmblemSearch);
}

/* An emblem's text, with a Trigger / Activate button beside each triggered or activated ability.
   The button fires it exactly as a permanent's ability popup does (fireTriggeredAbility /
   fireActivatedAbility), the emblem being the ability's source (CR 113.7, 114.4): its controller
   is the player who owns the emblem. Lines that cannot be fired are shown as plain text. */
function _renderEmblemText(e, previewText, finalStates) {
  const permId = e.permId;
  const fState = permId ? finalStates.get(permId) : null;
  const abilities = (fState && fState.abilities) || [];
  const triggers = new Map(Battlefield.extractTriggeredAbilities(abilities).map(t => [t.index, t]));
  const activated = new Map(Battlefield.extractActivatedAbilities(abilities).map(a => [a.index, a]));
  if (!triggers.size && !activated.size) {
    return previewText ? `<div class="emblem-oracle">${escapeHtml(previewText).replace(/\n/g, '<br>')}</div>` : '';
  }
  let html = '<div class="emblem-abilities">';
  abilities.forEach((line, idx) => {
    const t = triggers.get(idx), a = activated.get(idx);
    if (!t && !a) {
      html += `<div class="emblem-ability-line">${escapeHtml(line)}</div>`;
      return;
    }
    const isTrigger = !!t;
    const ab = t || a;
    const count = isTrigger ? Battlefield.getTriggerCount(permId, idx) : Battlefield.getActivateCount(permId, idx);
    const limit = isTrigger ? ab.triggerLimit : ab.activateLimit;
    const atLimit = limit !== null && limit !== undefined && count >= limit;
    const fn = isTrigger ? 'fireTriggeredAbility' : 'fireActivatedAbility';
    const label = isTrigger ? 'Trigger' : 'Activate';
    html += `<div class="emblem-ability-row">
      <span class="emblem-ability-line">${escapeHtml(_replaceYouControl(ab.fullText, permId))}</span>
      <button class="btn btn-sm btn-emblem-fire${isTrigger ? ' btn-emblem-trigger' : ' btn-emblem-activate'}"
        onclick="${fn}('${escapeAttr(permId)}', ${idx})" ${atLimit ? 'disabled' : ''}
        title="${label} this ability of the emblem">${label}${limit !== null && limit !== undefined ? ` (${count}/${limit})` : ''}</button>
    </div>`;
  });
  return html + '</div>';
}

function openEmblemSearch() {
  _emblemSearchOpen = true;
  // The section defaults to collapsed; expand it so the search box is visible.
  openZonePane('emblem');
  renderEmblemPanel();
}

function closeEmblemSearch() { _emblemSearchOpen = false; renderEmblemPanel(); }

async function doEmblemSearch(query) {
  const resultsDiv = document.getElementById('emblem-search-results');
  if (!resultsDiv) return;
  if (query.length < 2) { resultsDiv.innerHTML = ''; return; }

  const scryfallQuery = `t:emblem ${query}`;
  try {
    const cards = await searchScryfall(scryfallQuery);
    _emblemSearchResults = cards || [];
    resultsDiv.innerHTML = _emblemSearchResults.slice(0, 10).map((card, i) => {
      const imgUri = card.image_uris?.small || '';
      return `<div class="commander-search-result" onclick="selectEmblem(${i})">
        ${imgUri ? `<img src="${imgUri}" class="commander-result-img">` : ''}
        <span>${escapeHtml(card.name)}</span>
      </div>`;
    }).join('') || '<div class="dim" style="padding:4px;">No results</div>';
  } catch (e) {
    resultsDiv.innerHTML = '<div class="dim" style="padding:4px;">Search error</div>';
  }
}

function selectEmblem(index) {
  const card = _emblemSearchResults[index];
  if (!card) return;
  Battlefield.addEmblem(card);
  _emblemSearchOpen = false;
  Battlefield.evaluate();
  renderAll();
}

function removeEmblemUI(index) {
  Battlefield.removeEmblem(index);
  Battlefield.evaluate();
  renderAll();
}
/* [END: EMBLEM-UI] */

/* ===== Graveyard Panel & Modal ===== */

function renderGraveyardPanel() {
  const panel = document.getElementById('graveyard-panel');
  if (!panel) return;

  let html = '';
  for (const player of Battlefield.players) {
    const graveyard = player.graveyard || [];
    const count = graveyard.length;
    const topCard = count > 0 ? graveyard[count - 1] : null;
    const playerLabel = _graveyardLabel(player);
    html += `<div class="graveyard-row" onclick="openGraveyardModal('${player.id}')">
      <span class="graveyard-label">${playerLabel}</span>
      <span class="graveyard-count">${count}</span>
      ${topCard
        ? `<span class="graveyard-top-name dim">${escapeHtml(topCard.name)}</span>`
        : '<span class="graveyard-empty dim">empty</span>'}
    </div>`;
  }

  panel.innerHTML = html || '<div class="dim" style="font-size:11px;padding:4px 0;">No players</div>';
}

let _graveyardModalPlayerId = null;

function openGraveyardModal(playerId) {
  _graveyardModalPlayerId = playerId;
  const player = Battlefield.getPlayer(playerId);
  if (!player) return;

  const graveyard = player.graveyard || [];
  const playerLabel = _graveyardLabel(player);

  const overlay = _createModalOverlay('graveyard-modal-overlay', closeGraveyardModal);
  overlay.innerHTML = _zoneModalHtml('modal-graveyard', playerLabel, 'closeGraveyardModal', 'Add a card to the graveyard:', 'graveyard',
    `Cards in graveyard <span class="graveyard-modal-count">(${graveyard.length})</span>:`, 'graveyard-card-list', _renderGraveyardList(graveyard, playerId));

  document.body.appendChild(overlay);
  _bindZoneSearch('graveyard', 'graveyardAddCard');
}

/* The shell of the graveyard, library and exile pop-ups: a search for a card to add, then the zone's list. */
function _zoneModalHtml(cls, title, closeFn, addLabel, prefix, listLabel, listId, listHtml) {
  return `
    <div class="modal ${cls}">
      <div class="modal-header">
        <h3>${title}</h3>
        <button class="modal-close" onclick="${closeFn}()">${uiIcon('close')}</button>
      </div>
      <div class="modal-body">
        <div class="modal-section-title">${addLabel}</div>
        <div class="modal-search-bar">
          <input type="text" id="${prefix}-search-input" placeholder="Search for a card\u2026" autocomplete="off">
        </div>
        <div class="modal-search-results" id="${prefix}-search-results"></div>
        <div class="graveyard-divider"></div>
        <div class="modal-section-title">${listLabel}</div>
        <div id="${listId}">${listHtml}</div>
      </div>
      <div class="modal-footer">
        <button class="btn btn-sm" onclick="${closeFn}()">Close</button>
      </div>
    </div>`;
}

/* A card's small image, or ''. */
function _zoneImg(card) { return card.image_uris?.small || card.card_faces?.[0]?.image_uris?.small || ''; }

/* A search box that runs fn(trimmed text) once typing pauses for ms. */
function _bindSearchInput(id, ms, fn) {
  const input = document.getElementById(id);
  if (!input) return;
  let timer = null;
  input.addEventListener('input', () => {
    clearTimeout(timer);
    timer = setTimeout(() => fn(input.value.trim()), ms);
  });
  input.focus();
}

/* The "Add a card" search of the graveyard and exile pop-ups: results call addFn(index). */
function _bindZoneSearch(prefix, addFn) {
  _bindSearchInput(prefix + '-search-input', 350, async q => {
    const container = document.getElementById(prefix + '-search-results');
    if (q.length < 2) { container.innerHTML = ''; return; }
    container.innerHTML = '<div class="search-loading">Searching…</div>';
    const cards = await searchScryfall(q);
    const box = document.getElementById(prefix + '-search-results');
    if (!box) return;
    if (!cards || !cards.length) { box.innerHTML = '<div class="search-empty">No results</div>'; return; }
    box.innerHTML = cards.slice(0, 20).map((card, i) => {
      const imgUrl = _zoneImg(card);
      return `<div class="modal-perm-item" onclick="${addFn}(${i})">
      ${imgUrl ? `<img src="${imgUrl}" alt="" onerror="this.style.display='none'">` : ''}
      <div class="perm-info">
        <div class="perm-name">${escapeHtml(card.name)}</div>
        <div class="perm-type">${escapeHtml(card.type_line || '')}</div>
      </div>
    </div>`;
    }).join('');
  });
}

function _clearZoneSearch(prefix) {
  const input = document.getElementById(prefix + '-search-input');
  if (input) input.value = '';
  const results = document.getElementById(prefix + '-search-results');
  if (results) results.innerHTML = '';
}

function _libraryTitle(player) { return Battlefield.players.length > 1 ? 'Top of ' + escapeHtml(player.name) + "'s library" : 'Top of library'; }

function _graveyardLabel(player) { return Battlefield.players.length > 1 ? escapeHtml(player.name) + "'s Graveyard" : 'Graveyard'; }

/* The stickers on a graveyard or exile card, beside its name (CR 123.5). */
function _zoneStickerTag(card) {
  const stickers = (card && card.stickers) || [];
  return stickers.length ? ` <span class="zone-stickers">${stickers.map(stickerArtHtml).join('')}</span>` : '';
}

function _renderGraveyardList(graveyard, playerId) {
  if (!graveyard || graveyard.length === 0) return '<div class="graveyard-empty-msg">No cards in graveyard.</div>';
  // Show newest first (top of graveyard = last element in array)
  let html = '<div class="graveyard-list">';
  for (let i = graveyard.length - 1; i >= 0; i--) {
    const card = graveyard[i];
    const isTop = i === graveyard.length - 1;
    const imgUrl = _zoneImg(card);
    html += `<div class="graveyard-card-item${isTop ? ' graveyard-top-card' : ''}">
      ${imgUrl
        ? `<img src="${imgUrl}" alt="" onerror="this.style.display='none'" class="graveyard-card-img">`
        : '<div class="graveyard-card-img-placeholder"></div>'}
      <div class="perm-info">
        <div class="perm-name">${escapeHtml(card.name)}${isTop ? ' <span class="graveyard-top-badge">Top</span>' : ''}${_zoneStickerTag(card)}</div>
        <div class="perm-type">${escapeHtml(card.type_line || '')}</div>
        <button class="btn btn-sm zone-details-btn" onclick="openZoneCardDetails('graveyard','${escapeAttr(playerId)}',${i})">Details</button>
        <button class="btn btn-sm zone-details-btn" onclick="openZoneStickerModal('graveyard','${escapeAttr(playerId)}',${i})">Stickers</button>
      </div>
      <button class="graveyard-remove-btn" onclick="graveyardRemoveCard('${escapeAttr(playerId)}', ${i})" title="Remove">${uiIcon('close')}</button>
    </div>`;
  }
  html += '</div>';
  return html;
}

function _refreshGraveyardModal(playerId) {
  const player = Battlefield.getPlayer(playerId);
  if (!player) return;
  const listEl = document.getElementById('graveyard-card-list');
  if (listEl) listEl.innerHTML = _renderGraveyardList(player.graveyard || [], playerId);
  const countEl = document.querySelector('.graveyard-modal-count');
  if (countEl) countEl.textContent = `(${(player.graveyard || []).length})`;
}

function graveyardAddCard(idx) {
  const card = _scryfallLastResults[idx];
  if (!card || !_graveyardModalPlayerId) return;
  Battlefield.addToGraveyard(_graveyardModalPlayerId, card);
  renderAll();
  _refreshGraveyardModal(_graveyardModalPlayerId);
  _clearZoneSearch('graveyard');
}

function graveyardRemoveCard(playerId, index) {
  Battlefield.removeFromGraveyard(playerId, index);
  renderAll();
  _refreshGraveyardModal(playerId);
}

function closeGraveyardModal() { document.getElementById('graveyard-modal-overlay')?.remove(); _graveyardModalPlayerId = null; }

/* ===== Library Panel & Modal (top card only) ===== */
/* Cards that read the top card of a library (Conspicuous Snoop, Skill Borrower) take it from
   player.libraryTop. One card per player. */

function renderLibraryPanel() {
  const panel = document.getElementById('library-panel');
  if (!panel) return;
  let html = '';
  for (const player of Battlefield.players) {
    const top = player.libraryTop || null;
    const label = _libraryTitle(player);
    html += `<div class="graveyard-row" onclick="openLibraryModal('${player.id}')">
      <span class="graveyard-label">${label}</span>
      ${top
        ? `<span class="graveyard-top-name dim">${escapeHtml(top.name)}</span>`
        : '<span class="graveyard-empty dim">Not set</span>'}
    </div>`;
  }
  panel.innerHTML = html || '<div class="dim" style="font-size:11px;padding:4px 0;">No players</div>';
}

let _libraryModalPlayerId = null;
let _librarySearchResults = [];

function openLibraryModal(playerId) {
  const player = Battlefield.getPlayer(playerId);
  if (!player) return;
  _libraryModalPlayerId = playerId;
  const title = _libraryTitle(player);
  const overlay = _createModalOverlay('library-modal-overlay', closeLibraryModal);
  overlay.innerHTML = _zoneModalHtml('modal-graveyard', title, 'closeLibraryModal', 'Set the top card:', 'library',
    'Current top card:', 'library-top-card', _renderLibraryTop(player));
  document.body.appendChild(overlay);
  _bindSearchInput('library-search-input', 300, async q => {
    const results = document.getElementById('library-search-results');
    if (!results) return;
    if (q.length < 2) { results.innerHTML = ''; return; }
    results.innerHTML = '<div class="search-loading">Searching…</div>';
    _librarySearchResults = await searchScryfall(q);
    const box = document.getElementById('library-search-results');
    if (!box) return;
    box.innerHTML = _librarySearchResults.length
      ? _librarySearchResults.slice(0, 20).map((c, i) => {
          const imgUrl = _zoneImg(c);
          return `<div class="modal-perm-item" onclick="librarySetTop(${i})">
              ${imgUrl ? `<img src="${imgUrl}" alt="" onerror="this.style.display='none'">` : ''}
              <div class="perm-info">
                <div class="perm-name">${escapeHtml(c.name)}</div>
                <div class="perm-type">${escapeHtml(c.type_line || '')}</div>
              </div>
            </div>`;
        }).join('')
      : '<div class="search-empty">No results</div>';
  });
}

function _renderLibraryTop(player) {
  const card = player.libraryTop;
  if (!card) return '<div class="graveyard-empty-msg">No top card set.</div>';
  const imgUrl = _zoneImg(card);
  return `<div class="graveyard-list"><div class="graveyard-card-item graveyard-top-card">
    ${imgUrl
      ? `<img src="${imgUrl}" alt="" onerror="this.style.display='none'" class="graveyard-card-img">`
      : '<div class="graveyard-card-img-placeholder"></div>'}
    <div>
      <div class="perm-name">${escapeHtml(card.name)}</div>
      <div class="perm-type">${escapeHtml(card.type_line || '')}</div>
    </div>
    <button class="graveyard-remove-btn" onclick="libraryClearTop()" title="Remove">${uiIcon('close')}</button>
  </div></div>`;
}

function _refreshLibraryModal() {
  const player = Battlefield.getPlayer(_libraryModalPlayerId);
  const el = document.getElementById('library-top-card');
  if (player && el) el.innerHTML = _renderLibraryTop(player);
}

function librarySetTop(idx) {
  const card = _librarySearchResults[idx];
  if (!card || !_libraryModalPlayerId) return;
  Battlefield.setLibraryTop(_libraryModalPlayerId, card);
  renderAll();
  _refreshLibraryModal();
  _clearZoneSearch('library');
}

function libraryClearTop() {
  if (!_libraryModalPlayerId) return;
  Battlefield.setLibraryTop(_libraryModalPlayerId, null);
  renderAll();
  _refreshLibraryModal();
}

function closeLibraryModal() { document.getElementById('library-modal-overlay')?.remove(); _libraryModalPlayerId = null; }

/* ─── Exile Zone ──────────────────────────────────────────────────────────── */
/* [KEY: EXILE-UI] */

function renderExilePanel() {
  const panel = document.getElementById('exile-panel');
  if (!panel) return;
  const count = Battlefield.getExileCount();
  panel.innerHTML = `<div class="exile-row" onclick="openExileModal()">
    <span class="exile-label">Exile</span>
    <span class="exile-count">${count}</span>
    ${count === 0 ? '<span class="exile-empty dim">empty</span>' : ''}
  </div>`;
}

function openExileModal() {
  const overlay = _createModalOverlay('exile-modal-overlay', closeExileModal);
  overlay.innerHTML = _zoneModalHtml('modal-exile', 'Exile', 'closeExileModal', 'Add a card to exile:', 'exile',
    `Cards in exile <span class="exile-modal-count">(${Battlefield.exile.length})</span>:`, 'exile-card-list', _renderExileList());
  document.body.appendChild(overlay);
  _bindZoneSearch('exile', 'exileAddCard');
}

function _renderExileList() {
  if (!Battlefield.exile.length) return '<div class="exile-empty-msg">No cards in exile.</div>';
  let html = '<div class="exile-list">';
  // Show newest first
  for (let i = Battlefield.exile.length - 1; i >= 0; i--) {
    const entry = Battlefield.exile[i];
    const card = entry.card;
    const id = escapeAttr(entry.id);
    const imgUrl = !entry.isFaceDown ? _zoneImg(card) : '';
    const displayName = entry.isFaceDown ? 'Face-down card' : escapeHtml(card.name || '');
    const typeLine = entry.isFaceDown ? '' : escapeHtml(card.type_line || '');
    const multi = Battlefield.players.length > 1;

    const ownerOpts = Battlefield.players.map(p =>
      `<option value="${escapeAttr(p.id)}"${entry.owner === p.id ? ' selected' : ''}>${escapeHtml(p.name)}</option>`
    ).join('');
    const ownerSelect = multi
      ? `<label class="exile-with-label">Owner:</label><select class="exile-owner-select" title="Owner" onchange="exileSetOwner('${id}', this.value)">${ownerOpts}</select>`
      : '';
    const ownerPlayer = multi && Battlefield.players.find(p => p.id === entry.owner);
    const ownerTag = ownerPlayer ? ` <span class="exile-owner-tag">${escapeHtml(ownerPlayer.name)}</span>` : '';

    const noneOpt = `<option value=""${!entry.exiledWithId ? ' selected' : ''}>(none)</option>`;
    const permOpts = Battlefield.permanents
      .filter(p => !p.isManualEffect || p.targetId)
      .map(p => {
        const pLabel = p.label ? ` [${p.label}]` : '';
        return `<option value="${escapeAttr(p.id)}"${entry.exiledWithId === p.id ? ' selected' : ''}>${escapeHtml(p.name)}${pLabel}</option>`;
      }).join('');
    const tagSelect = `<label class="exile-with-label">Exiled with:</label><select class="exile-tag-select" title="Exiled with" onchange="exileSetTag('${id}', this.value)">${noneOpt}${permOpts}</select>`;

    const counterPills = Object.entries(entry.counters || {}).map(([type, n]) =>
      `<span class="exile-counter-pill" title="${n}x ${escapeHtml(type)}">${escapeHtml(type)} ×${n}
        <button class="exile-counter-minus" onclick="exileRemoveCounter('${id}','${escapeAttr(type)}',1)" title="Remove 1">−</button>
      </span>`
    ).join('');

    // Counter dropdown: oracle types from this card + all battlefield permanents + global presets, deduplicated
    const cardTypes = parseTypeLine(card.type_line || '');
    const ctrTypes = new Set(_extractOracleCounterTypes(card.oracle_text || '', cardTypes.subtypes, cardTypes.types));
    for (const bp of Battlefield.permanents) {
      if (bp.oracleCounterTypes) for (const t of bp.oracleCounterTypes) ctrTypes.add(t);
    }
    const ctrOpts = [
      ...[...ctrTypes].map(t => `<option value="${escapeAttr(t)}">${escapeHtml(t.charAt(0).toUpperCase() + t.slice(1))}</option>`),
      ...COUNTER_PRESETS.filter(p => !ctrTypes.has(p.type)).map(p => `<option value="${escapeAttr(p.type)}">${escapeHtml(p.label)}</option>`),
    ].join('');
    const addCounterRow = `<div class="exile-add-counter-row">
      <select id="exile-counter-select-${id}" class="exile-counter-select">${ctrOpts}</select>
      <button class="exile-add-counter-btn" onclick="exileAddCounterFromSelect('${id}')">Add</button>
    </div>`;

    const faceDownBtn = `<button class="exile-facedown-btn${entry.isFaceDown ? ' active' : ''}" onclick="exileToggleFaceDown('${id}')" title="${entry.isFaceDown ? 'Turn face up' : 'Turn face down'}">${entry.isFaceDown ? 'Face up' : 'Face down'}</button>`;

    html += `<div class="exile-card-item" id="exile-item-${id}">
      <div class="exile-card-img-wrap">
        ${imgUrl
          ? `<img src="${imgUrl}" alt="" onerror="this.style.display='none'" class="exile-card-img">`
          : `<div class="exile-card-img-placeholder">${entry.isFaceDown ? '?' : ''}</div>`}
      </div>
      <div class="exile-card-info">
        <div class="perm-name">${displayName}${ownerTag}</div>
        ${typeLine ? `<div class="perm-type">${typeLine}</div>` : ''}
        ${!entry.isFaceDown ? `<button class="btn btn-sm zone-details-btn" onclick="openZoneCardDetails('exile','${id}')">Details</button>
        <button class="btn btn-sm zone-details-btn" onclick="openZoneStickerModal('exile','${id}')">Stickers</button>${_zoneStickerTag(entry.card)}` : ''}
        <div class="exile-card-controls">
          ${ownerSelect}
          ${tagSelect}
          ${faceDownBtn}
        </div>
        <div class="exile-counters-row">
          ${counterPills}
        </div>
        ${addCounterRow}
      </div>
      <button class="exile-remove-btn" onclick="exileRemoveEntry('${id}')" title="Remove">${uiIcon('close')}</button>
    </div>`;
  }
  html += '</div>';
  return html;
}


function _refreshExileModal() {
  const listEl = document.getElementById('exile-card-list');
  if (listEl) listEl.innerHTML = _renderExileList();
  const countEl = document.querySelector('.exile-modal-count');
  if (countEl) countEl.textContent = `(${Battlefield.exile.length})`;
}

function _exileChanged() { renderAll(); _refreshExileModal(); }

function exileAddCard(idx) {
  const card = _scryfallLastResults[idx];
  if (!card) return;
  Battlefield.addToExile(card, { owner: Battlefield.activePlayerId });
  _exileChanged();
  _clearZoneSearch('exile');
}

function exileRemoveEntry(entryId) { Battlefield.removeFromExile(entryId); _exileChanged(); }

function exileSetTag(entryId, permanentId) { Battlefield.setExileTag(entryId, permanentId || null); _exileChanged(); }

function exileSetOwner(entryId, playerId) { Battlefield.setExileOwner(entryId, playerId); _exileChanged(); }

function exileToggleFaceDown(entryId) {
  const entry = Battlefield.exile.find(e => e.id === entryId);
  if (!entry) return;
  Battlefield.setExileFaceDown(entryId, !entry.isFaceDown);
  _exileChanged();
}

function exileAddCounter(entryId, type, n) { Battlefield.addExileCounter(entryId, type, n); _exileChanged(); }

function exileRemoveCounter(entryId, type, n) { Battlefield.removeExileCounter(entryId, type, n); _exileChanged(); }

function exileAddCounterFromSelect(entryId) {
  const sel = document.getElementById('exile-counter-select-' + entryId);
  if (!sel || !sel.value) return;
  Battlefield.addExileCounter(entryId, sel.value, 1);
  _exileChanged();
}

function closeExileModal() { document.getElementById('exile-modal-overlay')?.remove(); }
/* [END: EXILE-UI] */

/* ---- Zone-card details popup ----
   Cards in exile / graveyard / the command zone aren't part of Battlefield.permanents, so
   getAllFinalStates() never evaluates them. This runs the real CR 613 engine on a throwaway
   permanent built from the raw card data — evaluated alongside the live battlefield perms so
   board effects flagged for non-battlefield zones (e.g. Mycosynth Lattice's colorless clause)
   reach it — then renders the full layer-inspector breakdown for an identical look. */
let _zoneDetailsCard = null;

/* Run the layer engine on a single zone card (computeZoneCardState, shared with other-card checks such as
   Volrath's Shapeshifter reading the graveyard top). The throwaway perm is flagged isZoneCard so
   effectAppliesToPerm only feeds it non-battlefield-zone effects. ownerId is "you" for its own CDAs. */
function evaluateZoneCard(card, zone, ownerId) { return computeZoneCardState(card, zone, ownerId); }

function openZoneCardDetails(zone, idA, idB) {
  let card = null, ownerId = null;
  if (zone === 'graveyard') {
    const player = Battlefield.getPlayer(idA);
    card = player && player.graveyard ? player.graveyard[idB] : null;
    ownerId = idA;
  } else if (zone === 'exile') {
    const entry = Battlefield.exile.find(e => e.id === idA);
    card = entry ? entry.card : null;
    ownerId = entry ? entry.owner : null;
  } else if (zone === 'commander') {
    // The command zone panel lists the active player's commanders.
    const c = Battlefield.commanders[idA];
    card = c ? c.card : null;
    ownerId = Battlefield.activePlayerId;
  }
  if (!card) return;
  _zoneDetailsCard = { card, zone, ownerId };
  _renderZoneDetailsModal();
}

function _renderZoneDetailsModal() {
  if (!_zoneDetailsCard) return;
  const { card, zone, ownerId } = _zoneDetailsCard;
  const result = evaluateZoneCard(card, zone, ownerId);
  const isRulesMode = Battlefield.explanationMode === 'rules';
  const name = result.base.name;
  const illustrator = card.artist || (card.card_faces && card.card_faces[0] && card.card_faces[0].artist) || '';
  const imageUri = _zoneImg(card);

  let body = `
    <div class="insp-header">
      <div class="insp-title-block">
        <h2 class="insp-title">${escapeHtml(name)}</h2>
        ${illustrator ? `<div class="insp-illustrator">Illus. ${escapeHtml(illustrator)}</div>` : ''}
      </div>
      ${imageUri ? `<img src="${escapeAttr(imageUri)}" class="insp-thumb" alt="">` : ''}
    </div>
    <div class="insp-section insp-final">
      <div class="insp-section-head insp-section-head-row">
        <h3>Final Computed State</h3>
        <span class="insp-head-actions"><button class="insp-highlight-toggle${_highlightChanges ? ' active' : ''}" onclick="event.stopPropagation(); toggleZoneDetailsHighlight()" title="Highlight everything that differs from the printed Base State">Highlight changes</button></span>
      </div>
      <div class="insp-section-body">
        ${renderStateBlock(result.final, isRulesMode, name, result.base, true)}
        ${result.final.types.includes('Creature') ? `<div class="insp-final-pt">${_finalPtHtml(result.final, result.base)}</div>` : ''}
      </div>
    </div>`;

  for (const layer of [...result.layers].reverse()) {
    const hasChanges = layer.applicationLog.some(a => a.changes.length > 0);
    const statusClass = !layer.active ? 'layer-inactive' : hasChanges ? 'layer-changed' : 'layer-unchanged';
    body += `<div class="insp-section ${statusClass} collapsed">
      <div class="insp-section-head" onclick="this.parentElement.classList.toggle('collapsed')">
        <span class="insp-section-arrow">${uiIcon('chevron')}</span>
        <h3>
          <span class="layer-badge">${layer.id}</span>
          ${escapeHtml(layer.name)}
          ${!layer.active ? '<span class="layer-tag inactive">inactive</span>' : ''}
          ${hasChanges ? '<span class="layer-tag changed">modified</span>' : ''}
        </h3>
        <span class="layer-cr">${layer.cr}</span>
      </div>
      <div class="insp-section-body">
        ${renderLayerBody(layer, isRulesMode, result.base.name, result.base)}
      </div>
    </div>`;
  }

  body += `<div class="insp-section collapsed">
    <div class="insp-section-head" onclick="this.parentElement.classList.toggle('collapsed')">
      <span class="insp-section-arrow">${uiIcon('chevron')}</span>
      <h3>Base State (Printed Characteristics)</h3>
    </div>
    <div class="insp-section-body">
      ${renderStateBlock(result.base, isRulesMode, result.base.name)}
    </div>
  </div>`;

  let overlay = document.getElementById('zone-details-overlay');
  if (!overlay) {
    overlay = _createModalOverlay('zone-details-overlay', closeZoneDetailsModal);
    document.body.appendChild(overlay);
  }
  overlay.innerHTML = `<div class="modal modal-zone-details">
    <div class="modal-header"><h3>Card Details</h3><button class="modal-close" onclick="closeZoneDetailsModal()">${uiIcon('close')}</button></div>
    <div class="modal-body">${body}</div>
  </div>`;
}

function toggleZoneDetailsHighlight() { _highlightChanges = !_highlightChanges; _renderZoneDetailsModal(); }

function closeZoneDetailsModal() { const overlay = document.getElementById('zone-details-overlay'); if (overlay) overlay.remove(); }
